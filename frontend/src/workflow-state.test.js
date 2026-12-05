import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeRuns} from './workflow-state.js';
const run = (version,status,id='run1')=>({id,version,status,created:'2026-12-05'});
test('delayed pending approval frame cannot restore an already approved task',()=>{
  const result=mergeRuns([run(3,'Completed')],[run(2,'Awaiting Approval')]);
  assert.equal(result[0].status,'Completed');
});
test('a newer rework or next-stage approval is displayed',()=>{
  const result=mergeRuns([run(3,'Running')],[run(4,'Awaiting Approval')]);
  assert.equal(result[0].version,4);
});
test('different workflow decisions do not overwrite each other',()=>{
  const result=mergeRuns([run(3,'Completed'),run(2,'Awaiting Approval','run2')],[run(4,'Running','run2')]);
  assert.deepEqual(result.map(r=>r.status),['Completed','Running']);
});
