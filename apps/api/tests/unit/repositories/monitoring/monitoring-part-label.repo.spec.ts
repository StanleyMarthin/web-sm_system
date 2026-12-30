import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const sqliteModule = 'bun:sqlite';
const { Database } = await import(sqliteModule);

const source = readFileSync(new URL('../../../../src/repositories/monitoring/monitoring.repo.ts', import.meta.url), 'utf8');
const expression = source.match(/CASE WHEN mjt\.is_teknis = 0 THEN[\s\S]*?END AS panelName/u)?.[0];
assert.ok(expression, 'Monitoring part label SQL must be present');

function label(part: string | null, panel: string | null, technical = 1, finding: string | null = null) {
  const db = new Database(':memory:');
  try {
    return db.query(`SELECT ${expression} FROM
      (SELECT ? AS name_part, ? AS panel_name, NULL AS alias_name) mp
      CROSS JOIN (SELECT ? AS is_teknis) mjt
      CROSS JOIN (SELECT 'SECTION' AS section_name, ? AS temuan_awal) cd
      CROSS JOIN (SELECT 'JOB' AS jobdescription) p`).get(part, panel, technical, finding) as { panelName: string | null };
  } finally { db.close(); }
}

describe('monitoring identifies the selected part', () => {
  it('keeps different parts distinct under the same panel group', () => {
    assert.equal(label('PEREDAM TULANGAN BAWAH JOK DEPAN RH/LH', 'PEREDAM').panelName,
      'PEREDAM TULANGAN BAWAH JOK DEPAN RH/LH');
    assert.equal(label('PEREDAM BAWAH DASHBOARD DEPAN LH', 'PEREDAM').panelName,
      'PEREDAM BAWAH DASHBOARD DEPAN LH');
  });

  it('falls back through blank part names and retains nontechnical free text', () => {
    assert.equal(label('  ', 'PEREDAM').panelName, 'PEREDAM');
    assert.equal(label(null, null).panelName, null);
    assert.equal(label(null, null, 0, 'AREA TRAINING').panelName, 'AREA TRAINING');
  });
});
