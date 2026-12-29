// Run the real scoring and audit implementations with no extra test dependencies.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(relative, imports = {}) {
  const filename = path.resolve(__dirname, '../src', relative);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', code)(name => imports[name] || require(name), mod, mod.exports);
  return mod.exports;
}
const shared = load('lib/batakAllStars.ts');
const scoring = load('lib/superliga.ts', { './batakAllStars': shared });
const mundial = load('lib/mundial.ts', { './superliga': scoring });
const Matches = load('app/mundial/MundialMatches.tsx', {
  '@/lib/superliga': scoring,
  './mundial.module.css': new Proxy({}, { get: (_, key) => key === '__esModule' ? false : key }),
}).default;
const captain = id => ({ steamId: id });
const captains = { team1: captain('1'), team2: captain('2') };
const map = (s1 = 13, s2 = 7, t1 = 'Alpha', t2 = 'Bravo', p1 = '1') => ({
  team1: { name: t1, score: s1, players: [{ steam_id: p1 }] },
  team2: { name: t2, score: s2, players: [{ steam_id: '2' }] },
});
function fixture() {
  return {
    sonmacByDate: {
      '2026-09-30': { maps: { de_dust2: map() } },
      '2026-10-01': { maps: { de_dust2: map(), de_mirage: map(8, 13, 'Alpha', 'Bravo', '3'), de_nuke: map(13, 4, 'Charlie', 'Delta') } },
      '2026-10-02': { maps: { de_dust2: map() } },
      '2026-10-04': { maps: { de_dust2: map() } },
    },
    captainsByDate: {
      '2026-09-30': captains, '2026-10-01': captains,
      '2026-10-02': { team1: captain('1') }, '2026-10-03': captains,
      '2026-10-04': captains, '2026-10-05': captains,
    },
    mapOverrides: {
      '2026-10-01': [
        { mapName: 'de_dust2', team1Score: 13, team2Score: 0 },
        { mapName: 'de_inferno', team1Name: 'Bravo', team2Name: 'Alpha', team1Score: 10, team2Score: 13 },
      ],
      '2026-10-06': [{ mapName: 'de_nuke', team1Score: 13, team2Score: 2 }],
    },
    manualNights: {
      '2026-10-01': { team1Players: [{ steamId: '1' }], team2Players: [{ steamId: '2' }], maps: [{ mapName: 'de_ancient', team1Score: 13, team2Score: 0 }] },
      '2026-10-03': { team1Name: 'Alpha', team2Name: 'Bravo', team1Players: [{ steamId: '1' }], team2Players: [{ steamId: '2' }], maps: [{ mapName: 'de_anubis', team1Score: 16, team2Score: 14 }] },
    },
    config: { scoring: scoring.DEFAULT_SUPERLIGA_SCORING, leagues: [{ id: 'mundial', name: 'Mundial', players: ['1', '2', '3'] }] },
    playersIndex: shared.buildPlayersIndex([{ steam_id: '1', name: 'Alice' }, { steam_id: '2', name: 'Bob' }, { steam_id: '3', name: 'Cem' }]),
    seasonStart: '2026-10-01',
    upToNight: 2,
  };
}
const audit = params => mundial.buildMundialMatchNights({ ...params, datesIncluded: scoring.computeSuperligaStandings(params).datesIncluded });

test('audit agrees with standings on season, captains and group limit, including captain-only dates', () => {
  const params = fixture();
  const nights = audit(params);
  assert.deepEqual(nights.map(n => [n.date, n.status]), [
    ['2026-10-06', 'missing-results'], ['2026-10-05', 'missing-results'],
    ['2026-10-04', 'after-groups'], ['2026-10-03', 'included'],
    ['2026-10-02', 'missing-captains'], ['2026-10-01', 'included'],
  ]);
  assert.deepEqual(nights.filter(n => n.nightNumber).map(n => n.nightNumber), [2, 1]);
  params.captainsByDate['2026-10-02'] = captains;
  assert.deepEqual(audit(params).filter(n => n.status === 'included').map(n => n.date), ['2026-10-02', '2026-10-01']);
  // A late captain assignment shifts the exact same group-night boundary as standings.
  assert.equal(audit(params).find(n => n.date === '2026-10-03').status, 'after-groups');
});

test('effective results preserve map rosters, align reversed overrides and prevent double counting', () => {
  const params = fixture();
  const night = audit(params).find(n => n.date === '2026-10-01');
  assert.deepEqual(night.maps.filter(m => !m.excludedReason).map(m => m.mapName), ['de_dust2', 'de_mirage', 'de_inferno']);
  assert.equal(night.maps.find(m => m.mapName === 'de_nuke').excludedReason, 'Ana lig dışı harita');
  assert.equal(night.maps.find(m => m.source === 'override' && m.mapName === 'de_dust2').excludedReason, 'Demo sonucu zaten var');
  assert.equal(night.maps.find(m => m.source === 'manual').excludedReason, 'Demo verisi kullanılıyor');
  const added = night.maps.find(m => m.mapName === 'de_inferno');
  assert.deepEqual([added.team1Score, added.team2Score, added.team1Name], [13, 10, 'Alpha']);
  const standings = scoring.computeSuperligaStandings(params).league.standings;
  const alice = standings.find(p => p.steamId === '1');
  const bob = standings.find(p => p.steamId === '2');
  const cem = standings.find(p => p.steamId === '3');
  assert.deepEqual(alice.nightBreakdown[0].maps.map(m => m.mapName), ['de_dust2', 'de_inferno']);
  assert.equal(alice.totalPoints, 66); // (21 + 18 + captain 5) + (17 + captain 5)
  assert.equal(bob.totalPoints, 35); // (20 + captain 5) + (overtime 5 + captain 5)
  assert.equal(cem.totalPoints, 18); // inferno override uses the night's combined roster
});

test('invalid scores are visible but cannot contribute map points', () => {
  const params = fixture();
  params.sonmacByDate['2026-10-01'].maps.de_dust2.team1.score = undefined;
  params.sonmacByDate['2026-10-01'].maps.de_mirage.team1.score = 13;
  const night = audit(params).find(n => n.date === '2026-10-01');
  assert.equal(night.status, 'included'); // preserve existing night-count semantics
  assert.equal(night.maps.filter(m => m.excludedReason === 'Geçerli sonuç yok').length, 2);
  assert.equal(scoring.computeSuperligaStandings(params).league.standings.find(p => p.steamId === '1').totalPoints, 45);
});

test('knockout seeds go to the top two eligible players in standings order', () => {
  const groups = [
    { id: 'A', rows: [
      { steamId: 'a1', nightsPlayed: 4, mapsPlayed: 10, captainNights: 1 },
      { steamId: 'a2', nightsPlayed: 7, mapsPlayed: 14, captainNights: 0 },
      { steamId: 'a3', nightsPlayed: 5, mapsPlayed: 10, captainNights: 1 },
      { steamId: 'a4', nightsPlayed: 8, mapsPlayed: 16, captainNights: 2 },
      { steamId: 'a5', nightsPlayed: 9, mapsPlayed: 18, captainNights: 2 },
    ] },
    { id: 'B', rows: [{ steamId: 'b1', nightsPlayed: 5, mapsPlayed: 10, captainNights: 1 }] },
  ];

  assert.deepEqual(mundial.getMundialGroupQualifiers(groups[0].rows).map(row => row.steamId), ['a3', 'a4']);
  const { matches } = mundial.buildBracket(groups, {}, { seedsKnown: true });
  assert.deepEqual(matches.qf1.player1, { steamId: 'a3', seed: 'A1' });
  assert.equal(matches.qf1.player2, null);
  assert.deepEqual(matches.qf3.player1, { steamId: 'b1', seed: 'B1' });
  assert.deepEqual(matches.qf3.player2, { steamId: 'a4', seed: 'A2' });
  assert.equal(mundial.buildBracket(groups, {}, { seedsKnown: false }).matches.qf1.player1, null);
});

test('configured quarter-final pairings replace the seeded ones and feed the semi-finals', () => {
  const row = steamId => ({ steamId, nightsPlayed: 5, mapsPlayed: 10, captainNights: 1 });
  const groups = ['A', 'B', 'C', 'D'].map(id => ({ id, rows: [row(`${id.toLowerCase()}1`), row(`${id.toLowerCase()}2`)] }));
  const pairings = { qf2: ['c1', 'd1'], qf4: ['d2', 'c2'] };
  const { matches } = mundial.buildBracket(groups, { qf2: { player1SteamId: 'c1', player2SteamId: 'd1', winnerSteamId: 'c1' } }, { seedsKnown: true, pairings });
  assert.deepEqual([matches.qf2.player1, matches.qf2.player2], [{ steamId: 'c1', seed: 'C1' }, { steamId: 'd1', seed: 'D1' }]);
  assert.deepEqual([matches.qf4.player1, matches.qf4.player2], [{ steamId: 'd2', seed: 'D2' }, { steamId: 'c2', seed: 'C2' }]);
  assert.deepEqual(matches.qf1.player2, { steamId: 'b2', seed: 'B2' }); // untouched slots keep the seeded pairing
  assert.deepEqual(matches.sf1.player2, { steamId: 'c1', seed: 'C1' });
});

test('qualification counts only played group nights and captaincy on those nights', () => {
  const params = fixture();
  params.sonmacByDate = {};
  params.mapOverrides = {};
  params.manualNights = {};
  params.captainsByDate = {};
  params.upToNight = 5;
  for (let i = 1; i <= 6; i++) {
    const date = `2026-10-0${i}`;
    params.sonmacByDate[date] = { maps: { de_dust2: map(), de_mirage: map() } };
    params.captainsByDate[date] = { team1: captain(i < 6 ? '3' : '1'), team2: captain('2') };
  }
  const rows = scoring.computeSuperligaStandings(params).league.standings;
  assert.deepEqual(rows.map(row => [row.steamId, row.nightsPlayed, row.captainNights]), [
    ['1', 5, 0], ['2', 5, 5], ['3', 0, 0],
  ]);
  assert.deepEqual(mundial.getMundialGroupQualifiers(rows).map(row => row.steamId), ['2']);
});

test('public panel renders scores, sources, captains and reasons, and guards loading/errors', () => {
  const params = fixture();
  const props = { nights: audit(params), scoring: params.config.scoring, groupStageLength: 2, nameOf: id => shared.displayNameForSteamId(id, params.playersIndex), loading: false, error: false, onRetry() {} };
  const html = renderToStaticMarkup(React.createElement(Matches, props));
  for (const text of ['Maçlar ve Sonuçlar', '2/2 gece · 4 harita sayıldı', 'Alice', 'Bob', 'Atanmadı', '13 – 7', '16 – 14', 'Elle eklenen harita', 'Manuel gece', 'Ana lig dışı harita', 'Demo sonucu zaten var', 'Grup aşaması dışında']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(renderToStaticMarkup(React.createElement(Matches, { ...props, loading: true })).includes('yükleniyor'));
  const failed = renderToStaticMarkup(React.createElement(Matches, { ...props, error: true }));
  assert.ok(failed.includes('doğrulanamıyor'));
  assert.ok(!failed.includes('harita sayıldı'));
  assert.ok(renderToStaticMarkup(React.createElement(Matches, { ...props, nights: [] })).includes('henüz maç kaydı yok'));
});

// ── Batak Mundial Sezon 2: captain bonus depends on the night's result ──────────────
const kaptanConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/data/mundial_sezon_2_config.json'), 'utf8'));
const mundialConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/data/mundial_config.json'), 'utf8'));

function captainNight(maps, extra = {}) {
  const params = fixture();
  return scoring.computeSuperligaStandings({
    ...params,
    config: { ...params.config, scoring: kaptanConfig.scoring },
    sonmacByDate: { '2026-10-01': { maps } },
    captainsByDate: { '2026-10-01': captains },
    mapOverrides: {}, manualNights: {}, upToNight: undefined, ...extra,
  }).league.standings;
}
const nightOf = (rows, id) => rows.find(p => p.steamId === id).nightBreakdown[0];

test('captains earn +25 for winning the night, +15 for losing and +20 each for a draw', () => {
  const swept = captainNight({ de_dust2: map(), de_mirage: map(13, 5) });
  assert.deepEqual([nightOf(swept, '1').captainResult, nightOf(swept, '1').captainBonus], ['win', 25]);
  assert.deepEqual([nightOf(swept, '2').captainResult, nightOf(swept, '2').captainBonus], ['loss', 15]);
  assert.equal(nightOf(swept, '1').points, 21 + 23 + 25);
  assert.equal(nightOf(swept, '2').points, 15);

  // One map each is a draw, however lopsided the scores.
  const split = captainNight({ de_dust2: map(13, 0), de_mirage: map(11, 13) });
  assert.deepEqual(['1', '2'].map(id => [nightOf(split, id).captainResult, nightOf(split, id).captainBonus]), [['draw', 20], ['draw', 20]]);

  const decider = captainNight({ de_dust2: map(), de_mirage: map(5, 13), de_nuke: map(10, 13) });
  assert.deepEqual(['1', '2'].map(id => nightOf(decider, id).captainBonus), [15, 25]);
});

test('the captain result follows the captain\'s team when sides swap or the captain sits a map out', () => {
  const swapped = {
    team1: { name: 'Bravo', score: 4, players: [{ steam_id: '2' }] },
    team2: { name: 'Alpha', score: 13, players: [{ steam_id: '1' }] },
  };
  const rows = captainNight({ de_dust2: map(), de_mirage: swapped });
  assert.deepEqual(['1', '2'].map(id => nightOf(rows, id).captainResult), ['win', 'loss']);

  // Captain 1 missed the second map (player 3 stood in): Alpha still lost it, so the night is a draw.
  const standIn = captainNight({ de_dust2: map(), de_mirage: map(8, 13, 'Alpha', 'Bravo', '3') });
  assert.deepEqual(['1', '2'].map(id => nightOf(standIn, id).captainResult), ['draw', 'draw']);
});

test('casual third maps do not decide the captain bonus; added maps and manual nights do', () => {
  const casual = captainNight({ de_dust2: map(), de_mirage: map(5, 13), de_nuke: map(13, 4, 'Charlie', 'Delta') });
  assert.equal(nightOf(casual, '1').captainResult, 'draw');

  const added = captainNight({ de_dust2: map() }, {
    mapOverrides: { '2026-10-01': [{ mapName: 'de_inferno', team1Name: 'Bravo', team2Name: 'Alpha', team1Score: 13, team2Score: 10 }] },
  });
  assert.deepEqual(['1', '2'].map(id => nightOf(added, id).captainResult), ['draw', 'draw']);

  const manual = captainNight({}, {
    sonmacByDate: {},
    manualNights: { '2026-10-01': { team1Players: [{ steamId: '1' }], team2Players: [{ steamId: '2' }], maps: [{ mapName: 'de_anubis', team1Score: 14, team2Score: 16 }] } },
  });
  assert.deepEqual(['1', '2'].map(id => nightOf(manual, id).captainBonus), [15, 25]);
});

test('Mundial and Superliga keep the flat +5 captain bonus', () => {
  const params = fixture();
  params.config = { ...params.config, scoring: mundialConfig.scoring };
  const rows = scoring.computeSuperligaStandings(params).league.standings;
  for (const id of ['1', '2']) for (const night of rows.find(p => p.steamId === id).nightBreakdown) {
    assert.equal(night.captainBonus, 5);
    assert.equal(night.captainResult, undefined);
  }
  assert.equal(scoring.describeCaptainBonus(mundialConfig.scoring), '+5');
  assert.equal(scoring.describeCaptainBonus(kaptanConfig.scoring), 'kazanan +25, kaybeden +15, berabere +20');
});

test('season configs do not overlap and the new pots cover 20 distinct known players', () => {
  assert.ok(mundialConfig.seasonEnd < kaptanConfig.seasonStart);
  assert.deepEqual(kaptanConfig.pots.map(p => p.players.length), [4, 4, 4, 4, 4]);
  const ids = kaptanConfig.pots.flatMap(p => p.players);
  assert.equal(new Set(ids).size, 20);
  assert.deepEqual([...ids].sort(), mundialConfig.pots.flatMap(p => p.players).sort());
  assert.deepEqual(ids.map(id => kaptanConfig.notes[id]), [
    'eskisigibi', 'Malawhur', 'daE', 'Cago', 'bobinaj', 'MeDoKa', 'darbe', 'wormik', 'sedo', 'HiLLbili', 'Titus', 'Uncle Iroh',
    'regarnur', 'ekl1ps', 'Nerull', 'AfterFart', 'Mustasem', 'mersido', 'Cavid-20', 'bekenbaver',
  ]);
  const known = new Map(JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/data/players.json'), 'utf8')).map(p => [String(p.steam_id || p.steamId), p.name]));
  for (const id of ids) assert.ok(known.has(id), id);
  // Same note for the same Steam ID in both seasons.
  for (const id of ids) assert.equal(kaptanConfig.notes[id], mundialConfig.notes[id]);
});

test('an archived season ignores nights after its last date', () => {
  const params = fixture();
  assert.deepEqual(scoring.computeSuperligaStandings({ ...params, upToNight: undefined, seasonEnd: '2026-10-03' }).datesIncluded, ['2026-10-01', '2026-10-03']);
  const nights = mundial.buildMundialMatchNights({ ...params, seasonEnd: '2026-10-03', datesIncluded: [] });
  assert.equal(nights[0].date, '2026-10-03');
});

test('public panel shows what each captain earned that night', () => {
  const params = { ...fixture(), sonmacByDate: { '2026-10-01': { maps: { de_dust2: map(), de_mirage: map(13, 5) } } }, mapOverrides: {}, manualNights: {} };
  params.captainsByDate = { '2026-10-01': captains };
  const html = renderToStaticMarkup(React.createElement(Matches, { nights: audit(params), scoring: kaptanConfig.scoring, groupStageLength: 15, nameOf: id => id, loading: false, error: false, onRetry() {} }));
  assert.ok(html.includes('Geceyi kazandı · +25'));
  assert.ok(html.includes('Geceyi kaybetti · +15'));
});
