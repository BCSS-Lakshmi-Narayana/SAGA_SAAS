/**
 * briefRoutes — the principal's intelligence brief.
 * ─────────────────────────────────────────────────────────────────────────────────────
 * Mounted at /api/brief.
 *
 * WHY ITS OWN ROUTER, AND NOT BOLTED ONTO /api/intelligence
 * ─────────────────────────────────────────────────────────
 * The clone learned this the hard way: its brief originally hung off the dashboard
 * router, which owns unrelated widgets. Sharing a router means sharing middleware, mount
 * path and blast radius for no reason, and `/api/intelligence` here already carries its
 * own page gate for three specific pages. A separate module keeps the surface explicit
 * and means a change to one cannot disturb the other.
 *
 * Every route requires authentication. The tenant's database is already in scope by the
 * time a handler runs — tenantMiddleware and tenantDbMiddleware run globally, before the
 * router — so a handler never resolves a tenant itself.
 */

const express = require('express');

const router = express.Router();

const { getBrief } = require('../controllers/briefController');
const { renderBriefPdf, getPdfStatus } = require('../controllers/briefPdfController');
const { getLeaderReport, getPoliticalReport } = require('../controllers/briefReportController');
const { startNarrativeBrief, getNarrativeBrief, downloadNarrativeBrief } = require('../controllers/narrativeBriefController');
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');

/**
 * Page gate.
 *
 * The brief is a read over data the holder can already see on the dashboards, so it
 * accepts any of the analytical pages rather than demanding a new permission nobody has
 * been granted yet. Turning on a brand-new page requirement would 403 every existing
 * user the moment this shipped.
 *
 * `requireAnyPageAccess` was an allow-all stub — `(req, res, next) => next()` — so the
 * brief was open to any authenticated user, and `/brief` was not in `ALL_PAGES` so it could
 * not even be granted or revoked in Access Management. Both are fixed: the page is
 * registered, admins hold it automatically (admin permissions are computed from ALL_PAGES),
 * and the guard now reads the real grant and fails closed.
 *
 * `/analytics` and `/unified-reports` below are NOT in ALL_PAGES — nobody can hold them, so
 * the guard drops them (RULE A in rbacMiddleware). They are kept so the list still matches
 * the frontend's verbatim, and so re-registering either page turns it on with no edit here.
 *
 * KEEP THIS LIST IDENTICAL to Layout.js's BRIEF_ACCESS / ACCESS_ALIASES. A mismatch
 * either hides a page the API would serve, or shows one the API will 403.
 */
router.use(protect, requireAnyPageAccess([
  '/brief', '/intelligence-dashboard', '/analytics', '/unified-reports', '/dashboard',
]));

// The brief is built over the whole state, not narrowed to a seat, so a seat
// login is refused rather than shown state-wide figures. Layout.js hides the menu item.
router.use(async (req, res, next) => {
  try {
    const { constituencyScopeFor } = require('../services/userScopeService');
    if ((await constituencyScopeFor(req)).unrestricted) return next();
    return res.status(403).json({
      code: 'SEAT_SCOPE_UNSUPPORTED',
      message: 'The Intelligence Brief covers the whole state and is not available to a constituency login.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/brief?days=30
 * GET /api/brief?from=YYYY-MM-DD&to=YYYY-MM-DD
 *     &leader=<canonical name>   focus every figure on one leader
 *     &handle=<handle>           focus on one author handle
 *
 * One call returning every module's outcome plus the cross-module findings.
 */
router.get('/', getBrief);

/**
 * GET /api/brief/leader-report?from&to[&leader][&handle]
 * The monitoring report for one leader, or all combined, built from individual posts.
 */
router.get('/leader-report', getLeaderReport);

/**
 * GET /api/brief/political-report?type=executive|politician&from&to[&leader]
 * Data for the Executive Brief and the Sentiment Report.
 */
router.get('/political-report', getPoliticalReport);

/**
 * The Narrative Brief: positive and negative instances for a period, made on the server.
 *   POST /api/brief/narrative  { from, to }   starts it, answers { id }
 *   GET  /api/brief/narrative/:id             how far it is
 *   GET  /api/brief/narrative/:id/pdf         the finished PDF
 * In steps, because the first report on a long period reads hundreds of posts, which takes longer
 * than a proxy keeps one request open.
 */
router.post('/narrative', startNarrativeBrief);
router.get('/narrative/:id', getNarrativeBrief);
router.get('/narrative/:id/pdf', downloadNarrativeBrief);

/**
 * POST /api/brief/pdf
 * The client sends the exact document it would otherwise have downloaded; Chrome's own
 * print engine turns it into a PDF with real, selectable text and the report's print
 * stylesheet honoured. See controllers/briefPdfController for what it refuses to load.
 */
router.post('/pdf', renderBriefPdf);

/**
 * GET /api/brief/pdf/status
 * Whether an export would produce readable Indic text, without rendering one. The failure
 * mode here is boxes inside a document, which nobody notices until a client opens it.
 */
router.get('/pdf/status', getPdfStatus);

module.exports = router;
