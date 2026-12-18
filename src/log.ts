/** سجل بسيط بوقت محلي واضح. */
const useColor = process.stdout.isTTY;
const colors: Record<string, string> = {
  ingest: '\x1b[36m',
  sim: '\x1b[35m',
  http: '\x1b[32m',
  db: '\x1b[33m',
  warn: '\x1b[31m',
};
export function log(tag: keyof typeof colors | string, message: string): void {
  const time = new Date().toISOString().slice(11, 19);
  const color = useColor ? colors[tag] ?? '' : '';
  const reset = useColor ? '\x1b[0m' : '';
  console.log(`${time} ${color}[${tag}]${reset} ${message}`);
}
