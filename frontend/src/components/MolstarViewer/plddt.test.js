import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLDDT_COLORS,
  confidenceSelections,
  computeAveragePlddt,
  formatAveragePlddt,
  getPlddtBand,
  computeDomainAveragePlddt,
  computeAllDomainPlddt,
} from './plddt.js';

test('maps confidence thresholds and groups only adjacent residues in the same band', () => {
  assert.equal(PLDDT_COLORS.length, 4);
  const selections = confidenceSelections({
    residueNumber: [1, 2, 3, 4, 5, 6, 8],
    confidenceScore: [100, 90, 89.99, 70, 50, 49.99, 0],
  }, 'B');
  assert.deepEqual(selections, [
    { struct_asym_id: 'B', start_residue_number: 1, end_residue_number: 2, color: '#0053d6' },
    { struct_asym_id: 'B', start_residue_number: 3, end_residue_number: 4, color: '#65cbf3' },
    { struct_asym_id: 'B', start_residue_number: 5, end_residue_number: 5, color: '#ffdb13' },
    { struct_asym_id: 'B', start_residue_number: 6, end_residue_number: 6, color: '#ff7d45' },
    { struct_asym_id: 'B', start_residue_number: 8, end_residue_number: 8, color: '#ff7d45' },
  ]);
});

test('rejects missing, inconsistent, or invalid confidence data', () => {
  for (const data of [
    null,
    { residueNumber: [], confidenceScore: [] },
    { residueNumber: [1, 2], confidenceScore: [50] },
    { residueNumber: [1, 1], confidenceScore: [50, 50] },
    { residueNumber: [1], confidenceScore: [101] },
    { residueNumber: [1], confidenceScore: [null] },
  ]) {
    assert.throws(() => confidenceSelections(data), /Invalid pLDDT/);
  }
});

test('computeAveragePlddt computes arithmetic mean for valid inputs and ignores invalid elements', () => {
  assert.equal(computeAveragePlddt({ confidenceScore: [95, 85, 65, 35] }), 70);
  assert.equal(computeAveragePlddt([90.5, 80.5]), 85.5);
  assert.equal(computeAveragePlddt([90, null, NaN, undefined, Infinity, -1, 101, '80', 70]), 80);
  assert.equal(computeAveragePlddt({ confidenceScore: [0, 100] }), 50);
  assert.equal(computeAveragePlddt(null), null);
  assert.equal(computeAveragePlddt(undefined), null);
  assert.equal(computeAveragePlddt({}), null);
  assert.equal(computeAveragePlddt({ confidenceScore: [] }), null);
  assert.equal(computeAveragePlddt({ confidenceScore: [null, 'bad', NaN, -5, 105] }), null);
});

test('formatAveragePlddt formats finite averages to 1 decimal place and falls back to N/A', () => {
  assert.equal(formatAveragePlddt(70), '70.0');
  assert.equal(formatAveragePlddt(89.44), '89.4');
  assert.equal(formatAveragePlddt(89.46), '89.5');
  assert.equal(formatAveragePlddt(null), 'N/A');
  assert.equal(formatAveragePlddt(undefined), 'N/A');
  assert.equal(formatAveragePlddt(NaN), 'N/A');
  assert.equal(formatAveragePlddt(Infinity), 'N/A');
});

test('getPlddtBand maps score thresholds accurately and rejects out-of-range inputs', () => {
  assert.equal(getPlddtBand(100)?.label, 'Very high (≥90)');
  assert.equal(getPlddtBand(90)?.color, '#0053d6');
  assert.equal(getPlddtBand(89.99)?.label, 'Confident (70–<90)');
  assert.equal(getPlddtBand(70)?.color, '#65cbf3');
  assert.equal(getPlddtBand(69.99)?.label, 'Low (50–<70)');
  assert.equal(getPlddtBand(50)?.color, '#ffdb13');
  assert.equal(getPlddtBand(49.99)?.label, 'Very low (<50)');
  assert.equal(getPlddtBand(0)?.color, '#ff7d45');

  for (const invalid of [-0.1, 100.1, NaN, Infinity, -Infinity, null, undefined, '90']) {
    assert.equal(getPlddtBand(invalid), null);
  }
});

test('computeDomainAveragePlddt handles single-segment, discontinuous, and overlapping multi-segment ranges without double counting', () => {
  const confidenceData = {
    residueNumber: [1, 2, 3, 4, 5, 10, 11, 12],
    confidenceScore: [90, 80, 70, 60, 50, 40, 20, 100],
  };

  // Single-segment domain average (residues 1..3 => (90+80+70)/3 = 80)
  assert.equal(computeDomainAveragePlddt(confidenceData, [{ start: 1, end: 3 }]), 80);

  // Discontinuous multi-segment domain average (1..2 and 10..11 => (90+80+40+20)/4 = 57.5)
  assert.equal(
    computeDomainAveragePlddt(confidenceData, [
      { start: 1, end: 2 },
      { start: 10, end: 11 },
    ]),
    57.5,
  );

  // Overlapping multi-segment ranges: residues 2 and 3 overlap between [1, 3] and [2, 4]
  // Unique covered residues are {1, 2, 3, 4} => (90+80+70+60)/4 = 75 (NOT (90+80+80+70+70+60)/6 = 75? Wait: choose asymmetric values!)
  const asymData = {
    residueNumber: [1, 2, 3, 4],
    confidenceScore: [100, 50, 50, 100],
  };
  // Unique residues {1,2,3,4}: mean = 300/4 = 75. If double-counted [1,3]+[2,4]: (100+50+50+50+50+100)/6 = 66.67!
  assert.equal(
    computeDomainAveragePlddt(asymData, [
      { start: 1, end: 3 },
      { start: 2, end: 4 },
    ]),
    75,
  );

  // Array-only input (1-indexed positions)
  assert.equal(computeDomainAveragePlddt([95, 85, 75, 65], [{ start: 2, end: 4 }]), 75);
});

test('computeDomainAveragePlddt returns null for out-of-range, empty, or invalid scores', () => {
  const confidenceData = {
    residueNumber: [10, 11, 12, 13],
    confidenceScore: [90, NaN, -5, 105],
  };

  // Out-of-range residues
  assert.equal(computeDomainAveragePlddt(confidenceData, [{ start: 1, end: 9 }]), null);
  // Range containing only invalid scores (11..13)
  assert.equal(computeDomainAveragePlddt(confidenceData, [{ start: 11, end: 13 }]), null);
  // Inverted range (start > end)
  assert.equal(computeDomainAveragePlddt(confidenceData, [{ start: 12, end: 10 }]), null);
  // Empty ranges / missing data
  assert.equal(computeDomainAveragePlddt(confidenceData, []), null);
  assert.equal(computeDomainAveragePlddt(null, [{ start: 10, end: 12 }]), null);
  assert.equal(computeDomainAveragePlddt({ confidenceScore: [] }, [{ start: 10, end: 12 }]), null);
});

test('computeAllDomainPlddt maps all domains and handles missing/invalid entries', () => {
  const confidenceData = {
    residueNumber: [1, 2, 3, 4, 20, 21],
    confidenceScore: [92, 88, 60, 40, 98, 94],
  };
  const domains = [
    { domain_id: 'nD1', ranges: [{ start: 1, end: 2 }] },
    { domain_id: 'nD2', ranges: [{ start: 3, end: 4 }, { start: 20, end: 21 }] },
    { domain_id: 'nD3', ranges: [{ start: 100, end: 120 }] },
    { id: 'fallbackKey', start: 1, end: 4 },
  ];
  const result = computeAllDomainPlddt(confidenceData, domains);
  assert.deepEqual(result, {
    nD1: 90,
    nD2: 73,
    nD3: null,
    fallbackKey: 70,
  });
  assert.deepEqual(computeAllDomainPlddt(confidenceData, []), {});
  assert.deepEqual(computeAllDomainPlddt(confidenceData, null), {});
});
