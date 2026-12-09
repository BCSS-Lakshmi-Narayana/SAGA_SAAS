# Font licences

Every font in this directory is licensed under the **SIL Open Font License, Version 1.1**,
which permits embedding in documents and redistribution with the software.

| Font | Copyright |
|---|---|
| Inter | Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) |
| Noto Sans Telugu | Copyright 2022 The Noto Project Authors (https://github.com/notofonts/telugu) |
| Noto Sans Kannada | Copyright 2022 The Noto Project Authors (https://github.com/notofonts/kannada) |
| Noto Sans Devanagari | Copyright 2022 The Noto Project Authors (https://github.com/notofonts/devanagari) |

Full licence text: https://openfontlicense.org/

## Why these files are committed rather than fetched

A PDF render has no retry. Loading faces from a font CDN at render time means the page can
finish before the files arrive, and Chrome then prints with system fallbacks — which on a
Linux server means Telugu and Kannada render as boxes. The files are inlined as data URIs
so a report embeds the same fonts with no network access at all, which is also what lets
the PDF route block every outbound request.
