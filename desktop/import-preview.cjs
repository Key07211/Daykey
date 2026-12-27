'use strict';
const { planImport } = require('../core/merge.cjs');
const { LIMITS } = require('../core/entries.cjs');

// Return counts and reasons only to the renderer. Never invent a shortened password or account.
function previewImport(entries, { rows, skippedRows = [] }) {
  const skipped = [...skippedRows];
  const limits = Object.entries(LIMITS);
  const accepted = rows.filter((row, index) => {
    const tooLong = limits.some(([field, limit]) =>
      typeof row[field] === 'string' && (row[field].length > limit || row[field].includes('\0'))) ||
      row.tags?.length > LIMITS.tags || row.tags?.some(tag => tag.length > LIMITS.tag);
    if (tooLong) skipped.push({ line: row.line ?? index + 1, reason: 'limit' });
    return !tooLong;
  });
  const { summary } = planImport(entries, accepted);
  const { added, updated, keptOlder, merged } = summary;
  for (const { line, reason } of summary.skippedRows) skipped.push({ line, reason });
  const total = rows.length + skippedRows.length;
  if (!total) throw new Error('No data rows.');
  return { rows: accepted, summary: { total, added, updated, keptOlder, merged, skipped: skipped.length,
    skippedRows: skipped.sort((a, b) => a.line - b.line).slice(0, 200) } };
}

module.exports = { previewImport };
