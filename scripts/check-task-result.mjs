import 'dotenv/config';
import { getResult } from '../dist/lib/jimeng.js';

const taskIds = ['4224631831638207845', '571568984127426202'];

for (const tid of taskIds) {
  try {
    const r = await getResult(tid);
    console.log('--- task_id:', tid, '---');
    console.log(JSON.stringify(r, null, 2));
  } catch (e) {
    console.log('--- task_id:', tid, '---');
    console.log('Error:', e.message);
  }
}
