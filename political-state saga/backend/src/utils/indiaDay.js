/**
 * indiaDay — where a chosen day begins and ends.
 *
 * Every page filters by days, and a day is an Indian day whatever clock the server runs on. With the
 * server's own clock, "24 Dec" covered different hours on two pages, and the list a figure opened did not
 * add up to the figure.
 */
const IST_MS = 330 * 60000;
const DAY_MS = 86400000;

const startOf = (value) => {
  if (value === null || value === undefined || value === '') return null;
  // A plain date is that day in India; a moment is the Indian day it falls in.
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(String(value).trim());
  const t = new Date(plain ? `${String(value).trim()}T00:00:00+05:30` : value).getTime();
  return Number.isNaN(t) ? null : new Date(Math.floor((t + IST_MS) / DAY_MS) * DAY_MS - IST_MS);
};

/** First moment of the day, or null for anything that is not a date. */
const startOfIndiaDay = startOf;
/** Last moment of the day, or null for anything that is not a date. */
const endOfIndiaDay = (value) => {
  const start = startOf(value);
  return start && new Date(start.getTime() + DAY_MS - 1);
};

module.exports = { startOfIndiaDay, endOfIndiaDay, INDIA_TIMEZONE: '+05:30' };
