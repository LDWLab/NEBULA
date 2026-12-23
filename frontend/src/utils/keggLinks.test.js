import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KEGG_ENTRY_BASE_URL,
  formatKeggUrl,
  extractKeggCompoundId,
  extractKeggReactionId,
  extractKeggEcId,
  extractKeggEcIds,
  getNodeKeggLinks,
} from './keggLinks.js';

test('formatKeggUrl formats valid IDs and rejects empty or non-string values', () => {
  assert.equal(KEGG_ENTRY_BASE_URL, 'https://www.kegg.jp/entry/');
  assert.equal(formatKeggUrl('C00025'), 'https://www.kegg.jp/entry/C00025');
  assert.equal(formatKeggUrl('R01748'), 'https://www.kegg.jp/entry/R01748');
  assert.equal(formatKeggUrl('1.4.1.2'), 'https://www.kegg.jp/entry/1.4.1.2');
  assert.equal(formatKeggUrl('  R01748  '), 'https://www.kegg.jp/entry/R01748');
  assert.equal(formatKeggUrl(''), null);
  assert.equal(formatKeggUrl('   '), null);
  assert.equal(formatKeggUrl(null), null);
  assert.equal(formatKeggUrl(undefined), null);
  assert.equal(formatKeggUrl(12345), null);
});

test('extractKeggCompoundId validates C##### IDs and rejects non-KEGG compounds', () => {
  assert.equal(extractKeggCompoundId('C00025'), 'C00025');
  assert.equal(extractKeggCompoundId('c00256'), 'C00256');
  assert.equal(extractKeggCompoundId('  cpd:C00025 '), 'C00025');
  assert.equal(extractKeggCompoundId('CPD:c00256'), 'C00256');
  assert.equal(extractKeggCompoundId('Z00029'), null);
  assert.equal(extractKeggCompoundId('C00404_syn'), null);
  assert.equal(extractKeggCompoundId('C0025'), null);
  assert.equal(extractKeggCompoundId('C000256'), null);
  assert.equal(extractKeggCompoundId(''), null);
  assert.equal(extractKeggCompoundId(null), null);
  assert.equal(extractKeggCompoundId(undefined), null);
});

test('extractKeggReactionId extracts base R##### IDs and rejects non-KEGG reactions', () => {
  assert.equal(extractKeggReactionId('R01748'), 'R01748');
  assert.equal(extractKeggReactionId('r01748'), 'R01748');
  assert.equal(extractKeggReactionId('rn:R01748'), 'R01748');
  assert.equal(extractKeggReactionId('R00470_v1'), 'R00470');
  assert.equal(extractKeggReactionId('R00430_gGTP_v1'), 'R00430');
  assert.equal(extractKeggReactionId('R01748_r'), 'R01748');
  assert.equal(extractKeggReactionId('R01748_p'), 'R01748');
  assert.equal(extractKeggReactionId('R00470_v1_forward_12'), 'R00470');
  assert.equal(extractKeggReactionId('RZ_515'), null);
  assert.equal(extractKeggReactionId('RZ_MoPterin'), null);
  assert.equal(extractKeggReactionId('LAO_FM'), null);
  assert.equal(extractKeggReactionId('FeS_C22150_syn'), null);
  assert.equal(extractKeggReactionId('C00404_syn'), null);
  assert.equal(extractKeggReactionId('N/A'), null);
  assert.equal(extractKeggReactionId(''), null);
  assert.equal(extractKeggReactionId(null), null);
});

test('extractKeggEcId validates four-part EC numbers and normalizes prefixes', () => {
  assert.equal(extractKeggEcId('1.4.1.2'), '1.4.1.2');
  assert.equal(extractKeggEcId('ec:1.4.1.2'), '1.4.1.2');
  assert.equal(extractKeggEcId('EC 1.4.1.2'), '1.4.1.2');
  assert.equal(extractKeggEcId('  EC: 1.4.1.2  '), '1.4.1.2');
  assert.equal(extractKeggEcId('N/A'), null);
  assert.equal(extractKeggEcId('1.1.1.-'), null);
  assert.equal(extractKeggEcId('1.4.1'), null);
  assert.equal(extractKeggEcId(''), null);
  assert.equal(extractKeggEcId(null), null);
});

test('extractKeggEcIds parses arrays and comma-separated strings, filtering invalid and deduplicating', () => {
  assert.deepEqual(
    extractKeggEcIds(['1.4.1.2', 'N/A', 'ec:1.4.1.2', '4.1.3.16', '', null, '1.1.1.-']),
    ['1.4.1.2', '4.1.3.16']
  );
  assert.deepEqual(
    extractKeggEcIds('EC 1.4.1.2, 4.1.3.16, 1.4.1.2, N/A'),
    ['1.4.1.2', '4.1.3.16']
  );
  assert.deepEqual(extractKeggEcIds([]), []);
  assert.deepEqual(extractKeggEcIds(null), []);
});

test('getNodeKeggLinks handles compound nodes (KEGG C##### vs non-KEGG Z#####) and candidate fallback', () => {
  assert.deepEqual(
    getNodeKeggLinks({ id: 'C00025', type: 'compound' }),
    [{ id: 'C00025', kind: 'compound', label: 'C00025', url: 'https://www.kegg.jp/entry/C00025' }]
  );

  // Priority-ordered fallback: empty/invalid c_id must not block valid id
  assert.deepEqual(
    getNodeKeggLinks({ c_id: '', id: 'c00256', kind: 'compound' }),
    [{ id: 'C00256', kind: 'compound', label: 'C00256', url: 'https://www.kegg.jp/entry/C00256' }]
  );
  assert.deepEqual(
    getNodeKeggLinks({ c_id: 'N/A', id: 'C00256', type: 'compound' }),
    [{ id: 'C00256', kind: 'compound', label: 'C00256', url: 'https://www.kegg.jp/entry/C00256' }]
  );

  assert.deepEqual(getNodeKeggLinks({ id: 'Z00029', type: 'compound' }), []);
});

test('getNodeKeggLinks handles reaction-in, reaction-out, and reaction nodes with EC merging and fallback', () => {
  assert.deepEqual(
    getNodeKeggLinks({
      id: 'R01748_r',
      type: 'reaction-in',
      label: 'R01748',
      reaction: { reaction: 'R01748', ec_list: ['1.4.1.2', 'N/A', '1.4.1.2'] },
    }),
    [
      { id: 'R01748', kind: 'reaction', label: 'R01748', url: 'https://www.kegg.jp/entry/R01748' },
      { id: '1.4.1.2', kind: 'ec', label: '1.4.1.2', url: 'https://www.kegg.jp/entry/1.4.1.2' },
    ]
  );

  assert.deepEqual(
    getNodeKeggLinks({
      id: 'R00470_v1_p',
      type: 'reaction-out',
      label: 'R00470_v1',
      reaction: { reaction: 'R00470_v1', ec_list: [] },
    }),
    [{ id: 'R00470', kind: 'reaction', label: 'R00470', url: 'https://www.kegg.jp/entry/R00470' }]
  );

  // Empty/placeholder earlier fields must not mask later valid reactionId or ecList
  assert.deepEqual(
    getNodeKeggLinks({
      type: 'reaction',
      r_id: 'N/A',
      reactionId: '',
      id: 'R00470_v1_forward_12',
      reaction: { reaction: 'R00470_v1', ec_list: ['N/A'] },
      ec_id: '',
      ecList: ['4.1.3.16', '1.1.1.1'],
      ec_list: ['4.1.3.16', '2.2.2.2'],
    }),
    [
      { id: 'R00470', kind: 'reaction', label: 'R00470', url: 'https://www.kegg.jp/entry/R00470' },
      { id: '4.1.3.16', kind: 'ec', label: '4.1.3.16', url: 'https://www.kegg.jp/entry/4.1.3.16' },
      { id: '1.1.1.1', kind: 'ec', label: '1.1.1.1', url: 'https://www.kegg.jp/entry/1.1.1.1' },
      { id: '2.2.2.2', kind: 'ec', label: '2.2.2.2', url: 'https://www.kegg.jp/entry/2.2.2.2' },
    ]
  );

  // Non-KEGG reaction without ECs returns empty
  assert.deepEqual(
    getNodeKeggLinks({
      id: 'RZ_515_r',
      type: 'reaction-in',
      label: 'RZ_515',
      reaction: { reaction: 'RZ_515', ec_list: ['N/A'] },
    }),
    []
  );

  // Non-KEGG reaction with C##### substring in name still exposes valid EC links only
  assert.deepEqual(
    getNodeKeggLinks({
      id: 'C00404_syn_r',
      type: 'reaction-in',
      label: 'C00404_syn',
      reaction: { reaction: 'C00404_syn', ec_list: ['2.7.4.1'] },
    }),
    [{ id: '2.7.4.1', kind: 'ec', label: '2.7.4.1', url: 'https://www.kegg.jp/entry/2.7.4.1' }]
  );
});

test('getNodeKeggLinks handles ec nodes and unknown/missing nodes', () => {
  assert.deepEqual(
    getNodeKeggLinks({ id: 'ec_1.4.1.2', type: 'ec', label: '1.4.1.2', ec: '1.4.1.2' }),
    [{ id: '1.4.1.2', kind: 'ec', label: '1.4.1.2', url: 'https://www.kegg.jp/entry/1.4.1.2' }]
  );

  assert.deepEqual(
    getNodeKeggLinks({ id: 'EC_2.7.4.1', type: 'ec', ec_id: '', ec: 'N/A', label: '' }),
    [{ id: '2.7.4.1', kind: 'ec', label: '2.7.4.1', url: 'https://www.kegg.jp/entry/2.7.4.1' }]
  );

  assert.deepEqual(getNodeKeggLinks({ id: 'ec_N/A', type: 'ec', label: 'N/A' }), []);
  assert.deepEqual(getNodeKeggLinks({ id: 'foo', type: 'unknown' }), []);
  assert.deepEqual(getNodeKeggLinks(null), []);
  assert.deepEqual(getNodeKeggLinks(undefined), []);
});
