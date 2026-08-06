/**
 * Slice `rows` for `page`. The stored page number is clamped rather than trusted:
 * deleting the last record on the final page, or tightening a filter, would
 * otherwise strand the user on an empty page.
 *
 * Kept apart from Pagination.jsx so it stays importable outside the browser.
 */
export const paginate = (rows, page, pageSize) => {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(Math.max(1, page), pageCount);
  const firstIndex = (currentPage - 1) * pageSize;
  const slice = rows.slice(firstIndex, firstIndex + pageSize);
  return { pageCount, currentPage, firstIndex, slice, from: firstIndex + 1, to: firstIndex + slice.length };
};

export default paginate;
