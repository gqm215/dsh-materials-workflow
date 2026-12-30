/**
 * Test helper: writeFileAtomic in a child process (for fault injection).
 * Usage: node store-write-child.mjs <file> <content>
 */
import { writeFileAtomic } from '../../../src/fsx.js';

const [file, content] = process.argv.slice(2);
await writeFileAtomic(file, content, { fsync: false });
process.stdout.write('WROTE\n');
