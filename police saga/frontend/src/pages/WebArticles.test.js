// Two layers, because they catch different things.
//
// The exported pure helpers are tested directly, the same way AlertCards.jsx
// exports its media helpers. On top of that the component is actually MOUNTED
// into jsdom with react-dom — @testing-library is not a dependency here, but
// react-dom is, and that is enough. The render layer exists because helper
// tests happily pass while the page is completely broken: a `const`
// useCallback referenced before its declaration throws a TDZ ReferenceError
// at render time and nothing else notices.

// The factory has to be self-contained: jest hoists jest.mock() above every
// const in this file, so a mock object declared up here would not exist yet.
jest.mock('../lib/api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(() => Promise.resolve({ data: {} })),
    post: jest.fn(() => Promise.resolve({ data: {} })),
    delete: jest.fn(() => Promise.resolve({ data: {} })),
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('date-fns', () => ({ format: () => '01 Jan 2026' }));
jest.mock('../components/ui/button', () => ({
  Button: ({ children, ...props }) => require('react').createElement('button', props, children),
}));
// Every icon this page uses, without listing them one by one.
jest.mock('lucide-react', () => new Proxy({}, {
  get: () => () => null,
}));

import mockApi from '../lib/api';
import WebArticles, {
  normalizeKeywordInput,
  keywordMatchKey,
  keywordSectionLabel,
  hasKeyword,
  flattenKeywordOptions,
} from './WebArticles';

describe('WebArticles keywords tab module', () => {
  it('parses and exports the page component', () => {
    expect(typeof WebArticles).toBe('function');
  });
});

// Actually rendering the component is what catches the class of bug the pure
// helper tests cannot: a `const` useCallback referenced before its
// declaration throws a TDZ ReferenceError during render, and every assertion
// about exported helpers still passes while the page is completely broken.
describe('WebArticles renders', () => {
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { act } = require('react-dom/test-utils');

  let container;

  beforeEach(() => {
    jest.clearAllMocks();
    mockApi.get.mockImplementation((url) => {
      if (url.includes('/keywords')) {
        return Promise.resolve({ data: {
          languages: [{
            language: 'English', language_key: 'english', enabled: true, count: 2,
            keywords: [{ id: 'a', value: 'Brics' }, { id: 'b', value: 'drugs' }],
          }],
          total_keywords: 2,
          can_manage: true,
        } });
      }
      if (url.includes('/sources')) {
        return Promise.resolve({ data: { sources: [], districts: [] } });
      }
      return Promise.resolve({ data: {
        articles: [], pagination: { page: 1, pages: 1, total: 0, limit: 20 },
        can_scrape: true, scrape_running: false, keyword_filtered: true,
      } });
    });
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  async function render() {
    const root = createRoot(container);
    await act(async () => { root.render(React.createElement(WebArticles)); });
    return root;
  }

  it('mounts without throwing', async () => {
    const errors = [];
    const spy = jest.spyOn(console, 'error').mockImplementation((...a) => errors.push(a[0]));
    await render();
    spy.mockRestore();

    const fatal = errors.filter(e => String(e).includes('ReferenceError')
      || String(e).includes('before initialization'));
    expect(fatal).toEqual([]);
    expect(container.textContent).toContain('Web Articles');
  });

  it('renders both tabs', async () => {
    await render();
    expect(container.textContent).toContain('Articles Feed');
    expect(container.textContent).toContain('Keywords');
  });

  it('loads the keyword configuration on mount', async () => {
    await render();
    const urls = mockApi.get.mock.calls.map(c => c[0]);
    expect(urls).toContain('/web-articles/keywords');
  });

  it('shows the keyword-restriction banner when the feed is narrowed', async () => {
    await render();
    expect(container.textContent).toContain('saved keyword');
  });

  // The search box must be bound to state that updates on THIS keystroke.
  // Binding it to the debounced value made every unrelated re-render snap the
  // box back to a stale value mid-typing, which reads as laggy/eaten letters.
  it('reflects typing in the search box immediately', async () => {
    await render();
    const box = container.querySelector('input[placeholder="Search articles..."]');
    expect(box).not.toBeNull();

    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value',
    ).set;

    await act(async () => {
      setValue.call(box, 'cricket');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // No timers advanced, no debounce elapsed — the character must be there.
    expect(box.value).toBe('cricket');
  });

  it('does not reset the search box when an unrelated re-render happens', async () => {
    await render();
    const box = container.querySelector('input[placeholder="Search articles..."]');
    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value',
    ).set;

    await act(async () => {
      setValue.call(box, 'dru');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Flush the pending promises a background fetch would resolve with; this
    // is exactly the re-render that used to wipe the half-typed word.
    await act(async () => { await Promise.resolve(); });

    expect(container.querySelector('input[placeholder="Search articles..."]').value)
      .toBe('dru');
  });

  it('renders the keyword chips on the Keywords tab', async () => {
    await render();
    const keywordsTab = [...container.querySelectorAll('button')]
      .find(b => b.textContent.includes('Keywords'));
    await act(async () => { keywordsTab.click(); });

    expect(container.textContent).toContain('ENGLISH KEYWORDS (2)');
    expect(container.textContent).toContain('Brics');
    expect(container.textContent).toContain('drugs');
  });
});

describe('normalizeKeywordInput', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeKeywordInput('  BRICS  ')).toBe('BRICS');
    expect(normalizeKeywordInput('New   Delhi')).toBe('New Delhi');
    expect(normalizeKeywordInput('\tModi\n')).toBe('Modi');
  });

  it('rejects empty and whitespace-only input', () => {
    expect(normalizeKeywordInput('')).toBe('');
    expect(normalizeKeywordInput('   ')).toBe('');
    expect(normalizeKeywordInput(null)).toBe('');
    expect(normalizeKeywordInput(undefined)).toBe('');
  });

  it('preserves Telugu, Hindi and other non-Latin scripts intact', () => {
    expect(normalizeKeywordInput('  తెలంగాణ  ')).toBe('తెలంగాణ');
    expect(normalizeKeywordInput('कांग्रेस')).toBe('कांग्रेस');
    expect(normalizeKeywordInput('  ఎన్నికలు ')).toBe('ఎన్నికలు');
    // Not mangled into '?' or stripped to ASCII.
    expect(normalizeKeywordInput('ప్రభుత్వం')).toHaveLength('ప్రభుత్వం'.length);
  });
});

describe('keywordMatchKey', () => {
  it('is case-insensitive for Latin script', () => {
    expect(keywordMatchKey('BRICS')).toBe(keywordMatchKey('brics'));
    expect(keywordMatchKey('Telangana')).toBe(keywordMatchKey('TELANGANA'));
  });

  it('leaves caseless scripts unchanged', () => {
    expect(keywordMatchKey('తెలంగాణ')).toBe('తెలంగాణ');
    expect(keywordMatchKey('कांग्रेस')).toBe('कांग्रेस');
  });

  it('does not collide distinct keywords', () => {
    expect(keywordMatchKey('BRICS')).not.toBe(keywordMatchKey('Modi'));
    expect(keywordMatchKey('తెలంగాణ')).not.toBe(keywordMatchKey('ఎన్నికలు'));
  });
});

describe('keywordSectionLabel', () => {
  it('matches the reference design', () => {
    expect(keywordSectionLabel('English', 5)).toBe('ENGLISH KEYWORDS (5)');
    expect(keywordSectionLabel('Telugu', 4)).toBe('TELUGU KEYWORDS (4)');
  });

  it('renders a new, empty section as (0)', () => {
    expect(keywordSectionLabel('Hindi', 0)).toBe('HINDI KEYWORDS (0)');
    expect(keywordSectionLabel('Hindi')).toBe('HINDI KEYWORDS (0)');
  });
});

describe('hasKeyword', () => {
  const english = {
    language: 'English',
    keywords: [{ id: 'a', value: 'BRICS' }, { id: 'b', value: 'Telangana' }],
  };
  const telugu = {
    language: 'Telugu',
    keywords: [{ id: 'c', value: 'తెలంగాణ' }],
  };

  it('detects an exact duplicate', () => {
    expect(hasKeyword(english, 'BRICS')).toBe(true);
  });

  it('detects a case-different duplicate', () => {
    expect(hasKeyword(english, 'brics')).toBe(true);
    expect(hasKeyword(english, '  BrIcS  ')).toBe(true);
  });

  it('detects a Unicode duplicate', () => {
    expect(hasKeyword(telugu, 'తెలంగాణ')).toBe(true);
    expect(hasKeyword(telugu, '  తెలంగాణ ')).toBe(true);
  });

  it('allows a genuinely new keyword', () => {
    expect(hasKeyword(english, 'Modi')).toBe(false);
    expect(hasKeyword(telugu, 'ఎన్నికలు')).toBe(false);
  });

  it('does not treat one language as another', () => {
    // 'తెలంగాణ' lives in Telugu; asking the English section must say no.
    expect(hasKeyword(english, 'తెలంగాణ')).toBe(false);
  });

  it('handles a missing section and empty input', () => {
    expect(hasKeyword(undefined, 'BRICS')).toBe(false);
    expect(hasKeyword(english, '')).toBe(false);
    expect(hasKeyword(english, '   ')).toBe(false);
  });
});

describe('flattenKeywordOptions', () => {
  const languages = [
    {
      language: 'English', language_key: 'english', enabled: true, count: 2,
      keywords: [{ id: 'a', value: 'BRICS' }, { id: 'b', value: 'Elections' }],
    },
    {
      language: 'Telugu', language_key: 'telugu', enabled: true, count: 1,
      keywords: [{ id: 'c', value: 'తెలంగాణ' }],
    },
  ];

  it('flattens every enabled section, keeping the language on each option', () => {
    expect(flattenKeywordOptions(languages)).toEqual([
      { id: 'a', value: 'BRICS', language: 'English' },
      { id: 'b', value: 'Elections', language: 'English' },
      { id: 'c', value: 'తెలంగాణ', language: 'Telugu' },
    ]);
  });

  it('omits a disabled configuration from the filter dropdown', () => {
    const withDisabled = [
      { ...languages[0], enabled: false },
      languages[1],
    ];
    const options = flattenKeywordOptions(withDisabled);
    expect(options.map(o => o.value)).toEqual(['తెలంగాణ']);
  });

  it('handles empty and missing input', () => {
    expect(flattenKeywordOptions([])).toEqual([]);
    expect(flattenKeywordOptions(undefined)).toEqual([]);
    expect(flattenKeywordOptions([{ language: 'English', keywords: [] }])).toEqual([]);
  });
});
