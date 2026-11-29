import { MetClient } from './met.ts';

try {
  const query = process.argv.slice(2).join(' ') || 'Monet';
  const result = await new MetClient().search(query);
  console.log(JSON.stringify(result, null, 2));
  console.log(`Search returned ${result.total} matches, ${result.items.length} verified images, ${result.failures.length} failed object requests.`);
  if (result.failures.length) process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
