import { MetClient } from './met.ts';

try {
  const args = process.argv.slice(2);
  const words: string[] = [];
  let page = 0, maxPages = 3;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--page') page = Number(args[++i]) - 1;
    else if (args[i] === '--pages') maxPages = Number(args[++i]);
    else if (args[i].startsWith('--')) throw new Error('Unknown option: ' + args[i]);
    else words.push(args[i]);
  }
  const query = words.join(' ') || 'Monet';
  const { pages, result } = await new MetClient().searchAvailable(query, page, true, maxPages);
  console.log(JSON.stringify({ total: result.total, page: result.page, nextPage: result.nextPage,
    items: result.items, pages: pages.map(p => ({ page: p.page + 1, inspected: p.inspected,
      eligible: p.items.length, excluded: p.excluded, failures: p.failures })) }, null, 2));
  console.log(`Search returned ${result.total} raw matches; inspected ${pages.reduce((n, p) => n + p.inspected, 0)} records across ${pages.length} page(s), found ${result.items.length} eligible images.`);
  if (result.nextPage !== null) console.log(`Next raw page: ${result.nextPage + 1}`);
  if (pages.some(p => p.failures.length)) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
