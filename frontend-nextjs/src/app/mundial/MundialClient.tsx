'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardList, Dices, Info, ListOrdered, Network, Trophy } from 'lucide-react';
import { useSession } from '@/contexts/SessionContext';
import { useLivePolling } from '@/lib/useLivePolling';
import { useStatsRefresh } from '@/lib/useStatsRefresh';
import { getDateKeyedPeriodData, isDateKeyedPeriodPayload } from '@/lib/statsPeriods';
import type { CaptainsByDateSnapshot, SonmacByDate } from '@/lib/batakAllStars';
import {
  buildPlayersIndex,
  computeSuperligaStandings,
  displayNameForSteamId,
  DEFAULT_SUPERLIGA_SCORING,
  describeCaptainBonus,
  type SuperligaConfig,
  type SuperligaManualNightsByDate,
  type SuperligaMapOverridesByDate,
  type SuperligaPlayerStanding,
} from '@/lib/superliga';
import {
  MUNDIAL_MIN_CAPTAIN_NIGHTS,
  MUNDIAL_MIN_NIGHTS_PLAYED,
  buildBracket,
  buildMundialMatchNights,
  drawParticipants,
  getMundialGroupQualifiers,
  isDrawComplete,
  potIndexBySteamId,
  splitStandingsIntoGroups,
  type MundialConfig,
  type MundialGroupTable,
  type MundialLiveData,
} from '@/lib/mundial';
import type { CupSeason } from '@/lib/cupSeasons';
import {
  CaptainAssignmentPanel,
  ManualNightPanel,
  MapOverridePanel,
  NightMapsDetail,
  PositionChangeIndicator,
  SeasonProgressBar,
  sortDatesDesc,
} from '@/components/superliga/SuperligaPanels';
import MundialDraw from './MundialDraw';
import MundialBracket from './MundialBracket';
import MundialMatches from './MundialMatches';
import styles from './mundial.module.css';

const TABS = [
  { key: 'kura', label: 'Kura', icon: Dices },
  { key: 'gruplar', label: 'Gruplar', icon: ListOrdered },
  { key: 'maclar', label: 'Maçlar ve Sonuçlar', icon: ClipboardList },
  { key: 'eleme', label: 'Eleme Tablosu', icon: Network },
  { key: 'format', label: 'Format', icon: Info },
] as const;
const ADMIN_TABS = [
  { key: 'kaptanlik', label: 'Kaptan Atama' },
  { key: 'overrides', label: 'Eksik Maç Ekle' },
  { key: 'manual', label: 'Manuel Gece' },
] as const;
type TabKey = typeof TABS[number]['key'] | typeof ADMIN_TABS[number]['key'];
const TAB_KEYS = new Set<string>([...TABS, ...ADMIN_TABS].map((t) => t.key));
const TAB_PARAM = 'sekme';

const DEFAULT_CONFIG: MundialConfig = { version: 1, pots: [], groupCount: 4, groupStageLength: 15 };

function GroupTable({
  group,
  previousRanks,
  potOf,
  wildcardIds,
  showQualifiers,
  expanded,
  onToggle,
}: {
  group: MundialGroupTable;
  previousRanks: Map<string, number> | null;
  potOf: Map<string, number>;
  wildcardIds: Set<string>;
  showQualifiers: boolean;
  expanded: string | null;
  onToggle: (steamId: string) => void;
}) {
  const isDeath = group.rows.some((row) => wildcardIds.has(row.steamId));
  const qualifiers = new Set(showQualifiers ? getMundialGroupQualifiers(group.rows).map((row) => row.steamId) : []);
  return (
    <div className={styles.groupCard}>
      <div className={styles.groupHead}>
        <span>GRUP {group.id}</span>
        {isDeath && <span className={styles.deathBadge}>ÖLÜM GRUBU 💀</span>}
      </div>
      <div className="overflow-x-auto">
        <table className={styles.table}>
          <thead>
            <tr>
              <th style={{ width: 34 }}>#</th>
              <th style={{ width: 24 }} aria-label="Pozisyon değişimi"></th>
              <th>Oyuncu</th>
              <th title="Oynanan gece">Gece</th>
              <th className={styles.hideSm} title="Kazanılan / oynanan harita">Harita</th>
              <th title="Kaptanlık gecesi">Kpt.</th>
              <th className={styles.hideSm} title="Toplam puan">Top.</th>
              <th title="Gece başına ortalama puan">Ort.</th>
            </tr>
          </thead>
          <tbody>
            {group.rows.map((row, idx) => {
              const qualifies = qualifiers.has(row.steamId);
              const prev = previousRanks?.get(row.steamId);
              const change: SuperligaPlayerStanding['positionChange'] = !previousRanks
                ? undefined
                : prev === undefined ? 'new' : idx < prev ? 'up' : idx > prev ? 'down' : 'same';
              const pot = potOf.get(row.steamId);
              const isOpen = expanded === row.steamId;
              return (
                <React.Fragment key={row.steamId}>
                  <tr className={qualifies ? styles.qualifyRow : ''} onClick={() => onToggle(row.steamId)}>
                    <td><b>{idx + 1}</b></td>
                    <td><PositionChangeIndicator change={change} /></td>
                    <td>
                      <span className="inline-flex items-center gap-2">
                        {pot !== undefined && <span className={styles.potBadge} data-pot={pot + 1} title={`${pot + 1}. torba`}>{pot + 1}</span>}
                        <span className="font-semibold">{row.name}</span>
                        {qualifies && <span className={styles.qualifyTag}>ÇF</span>}
                      </span>
                    </td>
                    <td>{row.nightsPlayed}</td>
                    <td className={styles.hideSm}>{row.mapsWon}/{row.mapsPlayed}</td>
                    <td>{row.captainNights}</td>
                    <td className={styles.hideSm}>{row.totalPoints}</td>
                    <td><span className={styles.avg}>{row.avgPoints.toFixed(1)}</span></td>
                  </tr>
                  {isOpen && (
                    <tr className={styles.breakdown}>
                      <td colSpan={8}>
                        {row.nightBreakdown.length === 0 ? (
                          <span className={styles.muted}>Henüz sayılan gece yok.</span>
                        ) : (
                          <div className="flex flex-col gap-2 py-1">
                            {row.nightBreakdown.map((entry) => (
                              <div key={entry.date} className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono">{entry.date}</span>
                                <NightMapsDetail entry={entry} />
                                {entry.isCaptain && <span>Kaptan{entry.captainResult ? ` (${CAPTAIN_RESULT_LABELS[entry.captainResult]})` : ''} +{entry.captainBonus}</span>}
                                <b className="ml-auto font-mono">{entry.points}</b>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FormatPanel({ season, config, nameOf }: { season: CupSeason; config: MundialConfig; nameOf: (id: string) => string }) {
  const s = config.scoring || DEFAULT_SUPERLIGA_SCORING;
  const groupCount = config.groupCount || 4;
  return (
    <div className={styles.formatGrid}>
      <div className={styles.panel}>
        <div className={styles.panelTitle}><Trophy className="h-5 w-5" />Format</div>
        <ul className={styles.formatList}>
          <li><b>{config.pots.length} torba.</b> {season.potsNote}</li>
          <li>Kurayla <b>{groupCount} gruba</b> ayrılıyoruz; her grupta her torbadan <b>en fazla bir</b> oyuncu var (Dünya Kupası eleme grubu usulü).</li>
          <li><b>Düşme/çıkma yok.</b> Bu sezonu &quot;altta kalan alt ligden başlar&quot; diye oynamadık.</li>
          <li>Grup aşaması <b>{config.groupStageLength || 15} gece</b> sürer. Maçlar her zamanki gibi karışık takımlarla oynanır; sıralama grup içinde yapılır.</li>
          <li>Çeyrek finale kalmak için grup aşamasında <b>en az {MUNDIAL_MIN_NIGHTS_PLAYED} gece oynamak</b> ve bu gecelerin <b>en az {MUNDIAL_MIN_CAPTAIN_NIGHTS} tanesinde kaptanlık yapmak</b> gerekir. Her grupta bu koşulları sağlayan en üst sıradaki iki oyuncu çeyrek finale kalır.</li>
          <li>Gruptan çıkan bir oyuncu en fazla <b>3 maç</b> daha oynar (çeyrek final, yarı final, final).</li>
          <li>Format tutarsa bir sonraki sezonun torbaları bu sezonun puanlarına göre yeniden oluşturulur ve yeniden kura çekilir.</li>
        </ul>
        <div className={styles.pairings}>
          <span>ÇF1 · A1 – B2</span>
          <span>ÇF3 · B1 – A2</span>
          <span>ÇF2 · C1 – D2</span>
          <span>ÇF4 · D1 – C2</span>
          <span>YF1 · ÇF1 – ÇF2</span>
          <span>YF2 · ÇF3 – ÇF4</span>
        </div>
      </div>
      <div className={styles.panel}>
        <div className={styles.panelTitle}>{season.scoringTitle}</div>
        <ul className={styles.formatList}>
          <li>Kazanılan her haritadan <b>{s.winPoints} puan + averaj</b> (skor farkı).</li>
          {typeof s.captainBonus === 'number' ? (
            <li>Kaptanlar kaptanlık yaptıkları her gece için <b>{describeCaptainBonus(s)} puan</b> alır.</li>
          ) : (
            <li>
              Kaptanlık bonusu gecenin sonucuna göre: geceyi kazanan kaptan <b>+{s.captainBonus.win}</b>, kaybeden kaptan <b>+{s.captainBonus.loss}</b>,
              beraberlikte ikisi de <b>+{s.captainBonus.draw}</b> puan. Geceyi daha çok harita kazanan takım kazanır; 1-1 berabere sayılır, averaja bakılmaz.
            </li>
          )}
          <li>Uzatmaya giden haritada kaybeden takım her uzatma serisi için <b>+{s.overtimeConsolationPerSeries}</b> teselli puanı alır (en fazla {s.maxOvertimeConsolationSeries} seri).</li>
          <li>Sıralama <b>gece başına ortalama puana</b> göre; eşitlikte kazanılan harita sayısı.</li>
          <li>Bir gecenin sayılması için <b>her iki takıma da kaptan atanmış</b> olmalı.</li>
        </ul>
        <div className="mt-4">
          <div className={styles.panelTitle}>Torbalar</div>
          <div className="flex flex-col gap-1 text-sm">
            {config.pots.map((pot, i) => (
              <div key={pot.id} className="flex flex-wrap items-center gap-2">
                <span className={styles.potBadge} data-pot={i + 1}>{pot.id}</span>
                <span>{pot.players.map(nameOf).join(', ')}{(config.tentative || []).some((id) => pot.players.includes(id)) ? ' (katılımı kurada belirlenir)' : ''}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const CAPTAIN_RESULT_LABELS = { win: 'kazandı', draw: 'berabere', loss: 'kaybetti' } as const;

export default function MundialClient({
  season,
  sonmacByDate: initialSonmacByDate,
  players,
  config: rawConfig,
}: {
  season: CupSeason;
  sonmacByDate: SonmacByDate;
  players: unknown;
  config: MundialConfig | null;
}) {
  const { user } = useSession();
  const config = rawConfig && Array.isArray(rawConfig.pots) ? rawConfig : DEFAULT_CONFIG;
  const scoring = config.scoring || DEFAULT_SUPERLIGA_SCORING;
  const seasonStart = config.seasonStart || null;
  const seasonEnd = config.seasonEnd || null;
  const groupStageLength = config.groupStageLength && config.groupStageLength > 0 ? config.groupStageLength : 15;
  const leagueName = season.name;

  const [sonmacByDate, setSonmacByDate] = useState<SonmacByDate>(initialSonmacByDate || {});
  useEffect(() => { setSonmacByDate(initialSonmacByDate || {}); }, [initialSonmacByDate]);
  useStatsRefresh({
    keys: ['sonmac_by_date_periods', 'sonmac_by_date'],
    onData: (payload) => {
      const next = isDateKeyedPeriodPayload<SonmacByDate[string]>(payload?.sonmac_by_date_periods) && payload.sonmac_by_date_periods.current_period
        ? getDateKeyedPeriodData(payload.sonmac_by_date_periods, payload.sonmac_by_date_periods.current_period)
        : payload?.sonmac_by_date;
      if (next && typeof next === 'object') setSonmacByDate((prev) => ({ ...prev, ...(next as SonmacByDate) }));
    },
  });

  const playersIndex = useMemo(() => buildPlayersIndex(players), [players]);
  const nameOf = useCallback(
    (steamId: string) => {
      const name = displayNameForSteamId(steamId, playersIndex);
      return name && name !== steamId ? name : config.notes?.[steamId] || steamId;
    },
    [playersIndex, config.notes],
  );

  // ── Live data ──
  const { data: mundialData, loading: mundialLoading, refetch: refetchMundial } = useLivePolling<MundialLiveData>({
    url: `/api/live/${season.slug}`,
    intervalMs: 2000,
    initialData: { draw: null, knockout: {} },
  });
  // The ceremony uses the draw as it unfolds; groups and the bracket only use a finished draw.
  const liveDraw = mundialData.draw || null;
  const ceremonyLive = !!liveDraw && !isDrawComplete(liveDraw);
  const draw = liveDraw && !ceremonyLive ? liveDraw : null;
  const knockoutResults = useMemo(() => mundialData.knockout || {}, [mundialData.knockout]);

  const { data: captainsData, loading: captainsLoading, error: captainsError, refetch: refetchCaptains } = useLivePolling<{ captainsByDate: CaptainsByDateSnapshot }>({
    url: '/api/live/superliga-captains', intervalMs: 5000, initialData: { captainsByDate: {} },
  });
  const captainsByDate = captainsData.captainsByDate || null;
  const { data: overridesData, loading: overridesLoading, error: overridesError, refetch: refetchOverrides } = useLivePolling<{ overridesByDate: SuperligaMapOverridesByDate }>({
    url: '/api/live/superliga-map-overrides', intervalMs: 5000, initialData: { overridesByDate: {} },
  });
  const mapOverrides = overridesData.overridesByDate || null;
  const { data: manualNightsData, loading: manualNightsLoading, error: manualNightsError, refetch: refetchManualNights } = useLivePolling<{ manualNightsByDate: SuperligaManualNightsByDate }>({
    url: '/api/live/superliga-manual-nights', intervalMs: 5000, initialData: { manualNightsByDate: {} },
  });
  const manualNights = manualNightsData.manualNightsByDate || null;

  // Admins and configured draw operators open the balls (verified server-side too).
  const [canOperate, setCanOperate] = useState(false);
  useEffect(() => {
    if (!user) { setCanOperate(false); return; }
    let cancelled = false;
    fetch(`/api/${season.slug}/operator`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setCanOperate(d?.canOperate === true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user, season.slug]);

  // ── Tabs ──
  const [tab, setTab] = useState<TabKey | null>(null);
  const seenDrawRef = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (mundialLoading) return;
    const drawKey = liveDraw?.createdAt ?? null;
    if (seenDrawRef.current === undefined) {
      // İlk yükleme: URL'deki sekme, yoksa kuranın durumuna göre.
      seenDrawRef.current = drawKey;
      let requested: string | null = null;
      try { requested = new URLSearchParams(window.location.search).get(TAB_PARAM); } catch {}
      if (ceremonyLive) setTab('kura');
      else if (requested && TAB_KEYS.has(requested)) setTab(requested as TabKey);
      else setTab(liveDraw ? 'gruplar' : 'kura');
      return;
    }
    if (drawKey !== seenDrawRef.current) {
      seenDrawRef.current = drawKey;
      // Kura canlı başladıysa herkesi törene al.
      if (ceremonyLive) setTab('kura');
    }
  }, [mundialLoading, liveDraw, ceremonyLive]);

  const selectTab = (next: TabKey) => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set(TAB_PARAM, next);
      window.history.replaceState(window.history.state, '', url);
    } catch {}
  };

  // ── Standings ──
  const participants = useMemo(
    () => (draw ? drawParticipants(draw) : config.pots.flatMap((pot) => pot.players)),
    [draw, config.pots],
  );
  const leagueConfig: SuperligaConfig = useMemo(() => ({
    version: 1,
    scoring,
    leagues: [{ id: season.slug, name: leagueName, players: participants }],
  }), [scoring, season.slug, leagueName, participants]);

  const standingsFor = useCallback((upToNight: number) => computeSuperligaStandings({
    config: leagueConfig,
    sonmacByDate,
    captainsByDate,
    mapOverrides,
    manualNights,
    seasonStart,
    seasonEnd,
    playersIndex,
    upToNight,
  }), [leagueConfig, sonmacByDate, captainsByDate, mapOverrides, manualNights, seasonStart, seasonEnd, playersIndex]);

  // Grup aşaması groupStageLength gece ile sınırlıdır; sonraki geceler (eleme) sayılmaz.
  const groupStage = useMemo(() => standingsFor(groupStageLength), [standingsFor, groupStageLength]);
  const playedNights = groupStage.datesIncluded.length;
  const matchNights = useMemo(() => buildMundialMatchNights({
    sonmacByDate, captainsByDate, mapOverrides, manualNights, seasonStart, seasonEnd,
    datesIncluded: groupStage.datesIncluded,
  }), [sonmacByDate, captainsByDate, mapOverrides, manualNights, seasonStart, seasonEnd, groupStage.datesIncluded]);
  const groupStageComplete = playedNights >= groupStageLength;

  const [selectedNight, setSelectedNight] = useState<number | null>(null);
  const viewNight = selectedNight === null ? playedNights : Math.min(selectedNight, playedNights);
  const viewed = useMemo(
    () => (viewNight >= playedNights ? groupStage : standingsFor(viewNight)),
    [viewNight, playedNights, groupStage, standingsFor],
  );
  const previous = useMemo(() => (viewNight > 1 ? standingsFor(viewNight - 1) : null), [viewNight, standingsFor]);

  const groups = useMemo(() => (draw ? splitStandingsIntoGroups(viewed.league.standings, draw) : null), [draw, viewed]);
  const previousGroupRanks = useMemo(() => {
    if (!draw || !previous) return null;
    const map = new Map<string, Map<string, number>>();
    for (const g of splitStandingsIntoGroups(previous.league.standings, draw)) {
      map.set(g.id, new Map(g.rows.map((row, i) => [row.steamId, i] as const)));
    }
    return map;
  }, [draw, previous]);

  const finalGroups = useMemo(() => (draw ? splitStandingsIntoGroups(groupStage.league.standings, draw) : null), [draw, groupStage]);
  const seedsKnown = !!draw && playedNights > 0;
  const bracket = useMemo(
    () => buildBracket(finalGroups, knockoutResults, { seedsKnown, pairings: config.knockoutPairings }),
    [finalGroups, knockoutResults, seedsKnown, config.knockoutPairings],
  );

  const potOf = useMemo(() => potIndexBySteamId(draw), [draw]);
  const wildcardIds = useMemo(() => new Set(config.wildcards || []), [config.wildcards]);
  const [expanded, setExpanded] = useState<string | null>(null);

  // ── Admin date pools ──
  const inSeason = useCallback((d: string) => (!seasonStart || d >= seasonStart) && (!seasonEnd || d <= seasonEnd), [seasonStart, seasonEnd]);
  const demoDates = useMemo(() => sortDatesDesc(Object.keys(sonmacByDate || {}).filter(inSeason)), [sonmacByDate, inSeason]);
  const availableDates = useMemo(() => {
    const set = new Set<string>([...Object.keys(sonmacByDate || {}), ...Object.keys(manualNights || {})]);
    return sortDatesDesc([...set].filter(inSeason));
  }, [sonmacByDate, manualNights, inSeason]);

  // ── Status ──
  const status = ceremonyLive
    ? { live: true, text: 'CANLI · Kura çekiliyor' }
    : !draw
      ? { live: false, text: 'Kura bekleniyor' }
      : bracket.championSteamId
        ? { live: false, text: `Şampiyon: ${nameOf(bracket.championSteamId)}` }
        : groupStageComplete
          ? { live: false, text: 'Eleme turu' }
          : { live: false, text: `Grup aşaması · ${playedNights}/${groupStageLength} gece` };

  const participantCount = liveDraw ? liveDraw.pots.reduce((n, p) => n + p.players.length, 0) : config.pots.reduce((n, p) => n + p.players.length, 0) - (config.tentative?.length || 0);

  return (
    <div className={styles.root} data-season={season.slug}>
      <section className={styles.hero}>
        <div className={styles.heroKicker}>{season.heroKicker}</div>
        <div className={styles.heroTitle}>Kura · Gruplar · Kupa</div>
        <p className={styles.heroText}>{season.heroText}</p>
        <div className={styles.heroFacts}>
          <span className={`${styles.heroFact} ${status.live ? styles.statusLive : ''}`}>
            {status.live && <span className={styles.liveDot} />}{status.text}
          </span>
          <span className={styles.heroFact}>{participantCount}{!liveDraw && config.tentative?.length ? '+' : ''} oyuncu</span>
          <span className={styles.heroFact}>{config.pots.length} torba · {config.groupCount || 4} grup</span>
          {typeof scoring.captainBonus !== 'number' && <span className={styles.heroFact}>Kaptan: {describeCaptainBonus(scoring)}</span>}
          {seasonStart && <span className={styles.heroFact}>Başlangıç: {seasonStart}</span>}
        </div>
      </section>

      <nav className={styles.tabs} aria-label={`${leagueName} bölümleri`}>
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => selectTab(key)}
            className={`${styles.tab} ${tab === key ? styles.tabActive : ''}`}
            aria-current={tab === key ? 'page' : undefined}
          >
            <Icon className="h-4 w-4" />{label}
            {key === 'kura' && ceremonyLive && <span className={styles.liveDot} />}
          </button>
        ))}
        <span className={styles.tabDivider} aria-hidden="true" />
        {ADMIN_TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => selectTab(key)}
            className={`${styles.tab} ${styles.tabAdmin} ${tab === key ? styles.tabActive : ''}`}
            aria-current={tab === key ? 'page' : undefined}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === null && <p className={styles.muted}>Yükleniyor…</p>}

      {tab === 'kura' && (
        <MundialDraw
          season={season}
          config={config}
          draw={liveDraw}
          nameOf={nameOf}
          user={user}
          canOperate={canOperate}
          onChanged={refetchMundial}
        />
      )}

      {tab === 'gruplar' && (
        !draw ? (
          <div className={styles.panel}>
            <div className={styles.panelTitle}>{ceremonyLive ? 'Kura çekiliyor' : 'Kura henüz çekilmedi'}</div>
            <p className={styles.muted}>{ceremonyLive ? 'Tören sürüyor; gruplar son top açılınca burada görünecek.' : 'Gruplar kura töreninden sonra burada görünecek.'}</p>
            <button type="button" className={`${styles.ghostButton} mt-3`} onClick={() => selectTab('kura')}><Dices className="h-4 w-4" />Kura sekmesine git</button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {playedNights > 0 && (
              <div className={styles.panel}>
                <SeasonProgressBar
                  played={playedNights}
                  total={groupStageLength}
                  selectedIndex={selectedNight}
                  onSelectIndex={setSelectedNight}
                  dates={groupStage.datesIncluded}
                  unit="gece"
                />
              </div>
            )}
            <div className={styles.legend}>
              <span><span className={styles.legendSwatch} />Çeyrek final sırası</span>
              <span>Eleme koşulu · En az {MUNDIAL_MIN_NIGHTS_PLAYED} oynanan gece ve {MUNDIAL_MIN_CAPTAIN_NIGHTS} kaptanlık gecesi</span>
              <span>Sıralama: gece başına ortalama puan</span>
              <span>Satıra tıkla: gece gece puanlar</span>
            </div>
            <div className={styles.standingsGrid}>
              {groups?.map((group) => (
                <GroupTable
                  key={group.id}
                  group={group}
                  previousRanks={previousGroupRanks?.get(group.id) || null}
                  potOf={potOf}
                  wildcardIds={wildcardIds}
                  showQualifiers={viewNight > 0}
                  expanded={expanded}
                  onToggle={(id) => setExpanded((cur) => (cur === id ? null : id))}
                />
              ))}
            </div>
            {groupStage.warnings.map((w, i) => (
              <p key={i} className={styles.message}>{w}</p>
            ))}
          </div>
        )
      )}

      {tab === 'eleme' && (
        !draw ? (
          <div className={styles.panel}>
            <div className={styles.panelTitle}>Eleme tablosu</div>
            <p className={styles.muted}>{ceremonyLive ? 'Kura çekiliyor; ' : ''}Kura tamamlanıp grup aşaması başlayınca eşleşmeler burada görünecek.</p>
          </div>
        ) : (
          <MundialBracket
            season={season}
            matches={bracket.matches}
            championSteamId={bracket.championSteamId}
            nameOf={nameOf}
            user={user}
            groupStageComplete={groupStageComplete}
            seedsKnown={seedsKnown}
            onChanged={refetchMundial}
          />
        )
      )}

      {tab === 'format' && <FormatPanel season={season} config={config} nameOf={nameOf} />}

      {tab === 'maclar' && (
        <MundialMatches
          nights={matchNights}
          scoring={scoring}
          groupStageLength={groupStageLength}
          nameOf={nameOf}
          loading={captainsLoading || overridesLoading || manualNightsLoading}
          error={!!(captainsError || overridesError || manualNightsError)}
          onRetry={() => { void refetchCaptains(); void refetchOverrides(); void refetchManualNights(); }}
        />
      )}

      {tab === 'kaptanlik' && (
        <CaptainAssignmentPanel
          availableDates={availableDates}
          sonmacByDate={sonmacByDate}
          manualNights={manualNights}
          captainsByDate={captainsByDate}
          playersIndex={playersIndex}
          user={user}
          refetchCaptains={refetchCaptains}
        />
      )}

      {tab === 'overrides' && (
        <MapOverridePanel
          scoring={scoring}
          availableDates={demoDates}
          sonmacByDate={sonmacByDate}
          mapOverrides={mapOverrides}
          user={user}
          onSaved={refetchOverrides}
        />
      )}

      {tab === 'manual' && (
        <ManualNightPanel
          scoring={scoring}
          poolSteamIds={participants}
          seasonStart={seasonStart}
          seasonEnd={seasonEnd}
          sonmacByDate={sonmacByDate}
          manualNights={manualNights}
          captainsByDate={captainsByDate}
          playersIndex={playersIndex}
          user={user}
          onSaved={refetchManualNights}
          refetchCaptains={refetchCaptains}
        />
      )}
    </div>
  );
}
