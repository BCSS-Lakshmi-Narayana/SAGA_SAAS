/**
 * pdfWorker — draws one PDF in its own process, then exits (started by htmlToPdf in
 * controllers/briefPdfController, which says why).
 */
const { renderPdf } = require('../controllers/briefPdfController');

process.on('disconnect', () => process.exit(1)); // backend stopped: do not leave a browser behind
process.once('message', async ({ html, options }) => {
  let reply;
  try { reply = { pdf: await renderPdf(html, options) }; } catch (e) { reply = { error: e.message }; }
  process.send(reply, () => process.exit(0));
});
