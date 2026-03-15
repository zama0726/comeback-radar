import { useState, useEffect, useRef, useCallback } from "react";

const POLL_INTERVAL = 90000;
const mono = "'JetBrains Mono', monospace";
const sans = "'DM Sans', sans-serif";

// ─── FETCH LIVE DATA VIA CLAUDE + WEB SEARCH ───────────────────────────────
async function fetchLiveGamesFromClaude(setDebug) {
  const log = (msg) => setDebug && setDebug(prev => [...(prev||[]).slice(-8), `${new Date().toLocaleTimeString()}: ${msg}`]);
  log("Starting API call...");

  const prompt = `Search for today's live college basketball (NCAAMB) scores. Check ESPN, CBS Sports, or similar for current scores and any box score stats you can find for games in progress.

After searching, respond with ONLY a JSON object using this structure (no other text, no markdown, no backticks before or after):

{"live":[{"id":"team1-team2","home":"HOME","away":"AWAY","home_name":"Home Full Name","away_name":"Away Full Name","home_score":45,"away_score":52,"clock":"8:32","period":2,"home_stats":{"fg_pct":45.0,"three_made":4,"three_att":12,"three_pct":33.3,"ft_pct":62.5,"off_reb":6,"total_reb":21,"assists":10,"steals":4,"blocks":2,"turnovers":8,"fouls":12,"paint_pts":20,"bench_pts":10,"pts_off_to":8,"second_chance_pts":6,"best_run":8},"away_stats":{},"home_players":[{"name":"Player Name","pos":"G","pts":15,"fg_pct":60.0,"three_made":2,"three_att":4,"reb":3,"ast":4,"stl":1,"to":2,"fouls":2}],"away_players":[]}],"upcoming":[{"home":"TEAM","away":"TEAM","home_name":"Full","away_name":"Full","time":"3:00 PM ET","note":"info"}],"recent":[{"home":"TEAM","away":"TEAM","home_score":75,"away_score":68,"note":"Final"}]}

CRITICAL RULES:
- Return ONLY the JSON object, nothing else
- If a stat is unknown, omit it or use 0
- Include at least top 3-5 scorers per team for live games
- If no games are live, set "live" to empty array []
- Use standard team abbreviations`;

  try {
    const response = await fetch("/api/claude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 4096,
        messages: [{ role: "user", content: prompt }],
        tools: [{ type: "web_search_20250305", name: "web_search" }]
      })
    });

    if (!response.ok) {
      log(`API error: ${response.status} ${response.statusText}`);
      return null;
    }

    const data = await response.json();
    log(`Got response with ${(data.content||[]).length} content blocks`);

    if (!data.content || data.content.length === 0) {
      log("Empty response content");
      return null;
    }

    // Log block types for debugging
    const blockTypes = data.content.map(b => b.type).join(", ");
    log(`Block types: ${blockTypes}`);

    // Extract all text blocks - the JSON should be in the last text block
    const textBlocks = data.content.filter(c => c.type === "text").map(c => c.text);
    
    if (textBlocks.length === 0) {
      log("No text blocks in response - might need a second turn");
      
      // If we only got tool_use blocks, the API needs us to send back tool results
      // But with web_search_20250305, results should be automatic
      // Let's check if there's useful data in tool_result blocks
      const toolResults = data.content.filter(c => c.type === "tool_result");
      if (toolResults.length > 0) {
        log(`Found ${toolResults.length} tool_result blocks but no text - model may still be processing`);
      }
      return null;
    }

    // Try each text block starting from the last (most likely to have the final JSON)
    for (let i = textBlocks.length - 1; i >= 0; i--) {
      const text = textBlocks[i].trim();
      log(`Trying text block ${i} (${text.length} chars): "${text.substring(0, 60)}..."`);
      
      const parsed = tryParseJSON(text, log);
      if (parsed && (parsed.live !== undefined || parsed.upcoming !== undefined || parsed.recent !== undefined)) {
        log(`Successfully parsed JSON from block ${i} — ${(parsed.live||[]).length} live, ${(parsed.upcoming||[]).length} upcoming, ${(parsed.recent||[]).length} recent`);
        return parsed;
      }
    }

    // If no block had valid JSON, try combining all text
    const allText = textBlocks.join("\n");
    const parsed = tryParseJSON(allText, log);
    if (parsed) {
      log(`Parsed from combined text — ${(parsed.live||[]).length} live games`);
      return parsed;
    }

    log("Could not parse JSON from any text block");
    log(`Last text block preview: "${textBlocks[textBlocks.length-1]?.substring(0, 200)}"`);
    return null;

  } catch (e) {
    log(`Fetch error: ${e.message}`);
    return null;
  }
}

function tryParseJSON(text, log) {
  if (!text) return null;
  
  // Strategy 1: Direct parse
  try { return JSON.parse(text); } catch {}
  
  // Strategy 2: Strip markdown fences
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()); } catch {}
  }
  
  // Strategy 3: Find JSON object boundaries
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try { return JSON.parse(text.slice(firstBrace, lastBrace + 1)); } catch(e) {
      if (log) log(`JSON boundary parse failed: ${e.message.substring(0, 50)}`);
    }
  }
  
  // Strategy 4: Try to fix common JSON issues
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    let jsonStr = text.slice(firstBrace, lastBrace + 1);
    // Remove trailing commas before ] or }
    jsonStr = jsonStr.replace(/,\s*([}\]])/g, "$1");
    // Remove any non-JSON text that snuck in
    try { return JSON.parse(jsonStr); } catch {}
  }
  
  return null;
}


// ─── TRANSFORM RAW DATA → GAME OBJECTS ──────────────────────────────────────
function transformToGameObject(raw) {
  if (!raw || !raw.home || !raw.away) return null;
  const h = raw.home, a = raw.away;
  return {
    id: raw.id || `${h}-${a}`.toLowerCase(),
    status: "inprogress",
    home: h, away: a,
    period: raw.period || 2,
    teams: {
      [h]: { name: raw.home_name || h, abbreviation: h },
      [a]: { name: raw.away_name || a, abbreviation: a }
    },
    clock: raw.clock || "0:00",
    score: { [h]: raw.home_score || 0, [a]: raw.away_score || 0 },
    team_stats: {
      [h]: buildTeamStats(raw.home_stats, raw.home_score),
      [a]: buildTeamStats(raw.away_stats, raw.away_score)
    },
    player_stats: {
      [h]: (raw.home_players || []).map(buildPlayer),
      [a]: (raw.away_players || []).map(buildPlayer)
    }
  };
}

function buildTeamStats(s, pts) {
  if (!s) s = {};
  const points = pts || s.points || 0;
  const fgPct = s.fg_pct || 0;
  const fgAtt = s.fg_att || (fgPct > 0 && s.fg_made ? Math.round(s.fg_made / fgPct * 100) : Math.round(points / 1.1));
  const fgMade = s.fg_made || Math.round(fgAtt * fgPct / 100);
  const threeAtt = s.three_att || 0;
  const threeMade = s.three_made || 0;
  const ftAtt = s.ft_att || 0;
  const ftMade = s.ft_made || 0;
  const ftPct = s.ft_pct || (ftAtt > 0 ? (ftMade / ftAtt * 100) : 0);
  const tsAtt = fgAtt + 0.44 * ftAtt;
  
  return {
    field_goals_made: fgMade, field_goals_att: fgAtt, field_goals_pct: fgPct,
    three_points_made: threeMade, three_points_att: threeAtt,
    three_points_pct: s.three_pct || (threeAtt > 0 ? threeMade / threeAtt * 100 : 0),
    free_throws_made: ftMade, free_throws_att: ftAtt, free_throws_pct: ftPct,
    offensive_rebounds: s.off_reb || 0, defensive_rebounds: s.def_reb || 0,
    total_rebounds: s.total_reb || (s.off_reb||0) + (s.def_reb||0),
    assists: s.assists || 0, steals: s.steals || 0, blocks: s.blocks || 0,
    total_turnovers: s.turnovers || 0, personal_fouls: s.fouls || 0, points,
    points_in_paint: s.paint_pts || 0, bench_points: s.bench_pts || 0,
    points_off_turnovers: s.pts_off_to || 0, second_chance_pts: s.second_chance_pts || 0,
    biggest_lead: s.biggest_lead || 0,
    true_shooting_pct: tsAtt > 0 ? (points / (2 * tsAtt)) * 100 : 0,
    effective_fg_pct: fgAtt > 0 ? ((fgMade + 0.5 * threeMade) / fgAtt) * 100 : 0,
    most_unanswered: { points: s.best_run || 0 }
  };
}

function buildPlayer(p) {
  if (!p) return { name: "Unknown", position: "G", stats: {} };
  const fgAtt = p.fg_att || 0;
  const fgMade = p.fg_made || 0;
  return {
    name: p.name || "Unknown", position: p.pos || "G",
    stats: {
      points: p.pts || 0, field_goals_made: fgMade, field_goals_att: fgAtt,
      field_goals_pct: p.fg_pct || (fgAtt > 0 ? fgMade / fgAtt * 100 : 0),
      three_points_made: p.three_made || 0, three_points_att: p.three_att || 0,
      three_points_pct: p.three_pct || ((p.three_att||0) > 0 ? (p.three_made||0) / p.three_att * 100 : 0),
      free_throws_made: p.ft_made || 0, free_throws_att: p.ft_att || 0,
      rebounds: p.reb || 0, assists: p.ast || 0, steals: p.stl || 0,
      blocks: p.blk || 0, turnovers: p.to || 0, personal_fouls: p.fouls || 0
    }
  };
}


// ─── COMEBACK ANALYSIS ENGINE ───────────────────────────────────────────────
function analyzeComeback(game) {
  if (!game || !game.team_stats || game.status !== "inprogress") return null;
  const { home, away, score, clock, team_stats, player_stats, period } = game;
  const homeScore = score[home] || 0;
  const awayScore = score[away] || 0;
  const deficit = Math.abs(homeScore - awayScore);
  if (deficit < 3) return null;
  
  const trailing = homeScore < awayScore ? home : away;
  const leading = trailing === home ? away : home;
  const ts = team_stats[trailing] || {};
  const ls = team_stats[leading] || {};
  const tp = player_stats?.[trailing] || [];
  const lp = player_stats?.[leading] || [];

  const parts = (clock || "0:00").split(":");
  const totalSec = (parseInt(parts[0]) || 0) * 60 + (parseInt(parts[1]) || 0);
  const isOT = period === "OT" || period === "OT1";
  const isFirstHalf = period === 1 || period === "1";
  
  // Remaining seconds: 1H = clock + full 2nd half, 2H = clock, OT = clock
  const remainSec = isFirstHalf ? totalSec + 1200 : totalSec;

  const t3pct = ts.three_points_pct || 0;
  const t3att = ts.three_points_att || 0;
  const t3made = ts.three_points_made || 0;
  const fgAtt = ts.field_goals_att || 1;
  const t3rate = t3att / fgAtt;

  const cold3 = tp.filter(p => (p.stats.three_points_att||0) >= 3 && (p.stats.three_points_pct||0) < 25);
  const hot3 = tp.filter(p => (p.stats.three_points_att||0) >= 2 && (p.stats.three_points_pct||0) >= 40);
  
  const lFouls = ls.personal_fouls || 0;
  const lpInTrouble = lp.filter(p => (p.stats.personal_fouls||0) >= 4);
  const tFTpct = ts.free_throws_pct || 0;
  const bonus = lFouls >= 7;
  
  const tSteals = ts.steals || 0;
  const lTO = ls.total_turnovers || 0;
  const tTO = ts.total_turnovers || 0;
  const toDiff = lTO - tTO;
  
  const tOReb = ts.offensive_rebounds || 0;
  const t2nd = ts.second_chance_pts || 0;
  const bestRun = ts.most_unanswered?.points || 0;
  const tBench = ts.bench_points || 0;
  const lBench = ls.bench_points || 0;
  const tPaint = ts.points_in_paint || 0;
  const lPaint = ls.points_in_paint || 0;
  const tTS = ts.true_shooting_pct || 0;
  const lTS = ls.true_shooting_pct || 0;
  const lFT = ls.free_throws_pct || 0;
  const lFTatt = ls.free_throws_att || 0;

  let cb = 50;
  const factors = [];
  const possLeft = Math.round((remainSec / 30) * 1.1);
  const possNeeded = Math.round(deficit / 2.2);
  const pR = possLeft / (possNeeded || 1);

  if (pR >= 3) cb += 12; else if (pR >= 2) cb += 8; else if (pR >= 1.5) cb += 4;
  else if (pR < 1) cb -= 15;
  if (isFirstHalf) cb += 15;

  if (t3rate >= 0.28 && t3pct >= 25) { cb += 8; factors.push({ type:"three_point", title:"Three-Point Arsenal", impact:"positive", detail:`Taking ${(t3rate*100).toFixed(0)}% of shots from three at ${t3pct.toFixed(1)}%. Volume to erase deficits fast.`, stat:`${t3made}/${t3att} 3PT` }); }
  if (cold3.length >= 2) { cb += 5; factors.push({ type:"cold_shooters", title:"Regression Candidates", impact:"positive", detail:`${cold3.length} shooters ice-cold from three (below 25% on 3+ attempts). Mean reversion could spark a run.`, stat:cold3.map(p=>p.name.split(" ").pop()).join(", ") }); }
  if (hot3.length >= 1) { cb += 4; factors.push({ type:"hot_shooter", title:"Hot Hand Active", impact:"positive", detail:`${hot3.map(p=>`${p.name} (${p.stats.three_points_made}/${p.stats.three_points_att} 3PT)`).join(", ")} locked in.`, stat:hot3.map(p=>`${p.name.split(" ").pop()}: ${p.stats.points}pts`).join(", ") }); }
  
  if ((lFouls - (ts.personal_fouls||0)) >= 4 || lpInTrouble.length >= 1) { cb += 8; factors.push({ type:"fouls", title:"Foul Trouble Pressure", impact:"positive", detail:`${leading} has ${lFouls} team fouls${lpInTrouble.length>0?` — ${lpInTrouble.map(p=>`${p.name.split(" ").pop()} (${p.stats.personal_fouls})`).join(", ")} in trouble`:""}. ${bonus?"In the bonus = free throws on every foul.":""}`, stat:`${lFouls} fouls` }); }
  if (tFTpct >= 75 && bonus) { cb += 6; factors.push({ type:"free_throws", title:"Free Throw Edge", impact:"positive", detail:`Shooting ${tFTpct.toFixed(1)}% FT with opponent in the bonus.`, stat:`${tFTpct.toFixed(1)}% FT` }); }
  if (toDiff >= 2 || tSteals >= 4) { cb += 7; factors.push({ type:"turnovers", title:"Turnover Machine", impact:"positive", detail:`${tSteals} steals, ${ts.points_off_turnovers||0} pts off TOs. ${leading} has ${lTO} turnovers.`, stat:`${tSteals} STL` }); }
  if (toDiff < -3) { cb -= 8; factors.push({ type:"own_turnovers", title:"Careless Ball-Handling", impact:"negative", detail:`${tTO} turnovers vs ${lTO} — bleeding possessions.`, stat:`${tTO} TOs` }); }
  if (tOReb >= 5 || t2nd >= 6) { cb += 7; factors.push({ type:"offensive_rebounds", title:"Second Chance Factory", impact:"positive", detail:`${tOReb} offensive boards, ${t2nd} second-chance points.`, stat:`${tOReb} OREB` }); }
  if (bestRun >= deficit*0.5 && bestRun >= 5) { cb += 9; factors.push({ type:"run_history", title:"Proven Run-Makers", impact:"positive", detail:`Already went on a ${bestRun}-0 run. ${deficit}-pt deficit is in range.`, stat:`${bestRun}-0 run` }); }
  if (tBench > lBench+5) { cb += 4; factors.push({ type:"bench", title:"Bench Depth", impact:"positive", detail:`${tBench} bench pts vs ${lBench}. Fresh legs.`, stat:`${tBench} bench` }); }
  if (tPaint >= lPaint+4) { cb += 5; factors.push({ type:"paint", title:"Paint Dominance", impact:"positive", detail:`${tPaint} pts in paint vs ${lPaint}. Rim attacks = fouls + high-% looks.`, stat:`${tPaint} paint` }); }
  if (lFT < 65 && lFTatt >= 4) { cb += 6; factors.push({ type:"lead_ft_weakness", title:"Can't Close at the Line", impact:"positive", detail:`${leading} at ${lFT.toFixed(1)}% FT. Will bleed points in foul-to-stop.`, stat:`${lFT.toFixed(1)}% FT` }); }
  if (tTS > lTS+3 && tTS > 0) { cb += 4; factors.push({ type:"efficiency", title:"Higher Efficiency", impact:"positive", detail:`TS% of ${tTS.toFixed(1)}% vs ${lTS.toFixed(1)}%. Deficit is possessions, not shot quality.`, stat:`${tTS.toFixed(1)}% TS` }); }

  const star = tp.length > 0 ? tp.reduce((b,p)=>(p.stats.points||0)>(b?.stats?.points||0)?p:b, tp[0]) : null;
  if (star && (star.stats.points||0) >= 10) { cb += 5; factors.push({ type:"star_player", title:"Star Player Active", impact:"positive", detail:`${star.name}: ${star.stats.points} pts on ${(star.stats.field_goals_pct||0).toFixed(1)}% shooting.`, stat:`${star.name.split(" ").pop()}: ${star.stats.points}pts` }); }

  if (deficit > 15) cb -= 15; else if (deficit > 12) cb -= 10; else if (deficit > 8) cb -= 5;
  if (remainSec > 1200) cb += 10; else if (remainSec > 600) cb += 5;
  else if (totalSec < 60) cb -= 20; else if (totalSec < 120) cb -= 10;

  cb = Math.max(5, Math.min(95, cb));

  return {
    trailing, leading, deficit, clock, totalSeconds: totalSec, period,
    isFirstHalf, isOT, remainingGameSeconds: remainSec,
    comebackScore: Math.round(cb),
    factors: factors.sort((a,b) => (a.impact==="positive"?0:1)-(b.impact==="positive"?0:1)),
    trailStats: ts, leadStats: ls,
    possessionsLeft: possLeft, possessionsNeeded: possNeeded,
    trailPlayers: tp, leadPlayers: lp,
    teams: game.teams, gameId: game.id
  };
}

// ─── AI NARRATIVE ───────────────────────────────────────────────────────────
async function generateNarrative(a) {
  if (!a) return null;
  const fSum = a.factors.filter(f=>f.impact==="positive").map(f=>`${f.title}: ${f.detail}`).join("\n");
  try {
    const r = await fetch("/api/claude", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ model:"claude-sonnet-4-20250514", max_tokens:1000,
        messages:[{role:"user",content:`Sharp sports analyst on live TV. 2-3 punchy sentences: why ${a.teams[a.trailing]?.name} (down ${a.deficit}, ${a.clock} left${a.isFirstHalf?" 1st half":a.isOT?" OT":""}) could come back vs ${a.teams[a.leading]?.name}. Reference stats. No preamble.\n\nFactors:\n${fSum||"Limited data."}\n\nComeback score: ${a.comebackScore}/100`}]
      })
    });
    const d = await r.json();
    return d.content?.find(c=>c.type==="text")?.text || null;
  } catch { return null; }
}


// ─── COMPONENTS ─────────────────────────────────────────────────────────────
const ScoreGauge = ({score}) => {
  const color = score>=70?"#00ff87":score>=55?"#7cff00":score>=40?"#ffc800":score>=25?"#ff7a00":"#ff3d5a";
  const label = score>=75?"HIGH ALERT":score>=60?"LIVE THREAT":score>=45?"WATCH LIST":score>=30?"LONGSHOT":"UNLIKELY";
  const c = 2*Math.PI*54;
  return (
    <div style={{position:"relative",width:140,height:120}}>
      <svg viewBox="0 0 120 100" style={{width:"100%",height:"100%"}}>
        <path d="M 10 80 A 54 54 0 1 1 110 80" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="8" strokeLinecap="round"/>
        <path d="M 10 80 A 54 54 0 1 1 110 80" fill="none" stroke={color} strokeWidth="8" strokeLinecap="round"
          strokeDasharray={c*0.75} strokeDashoffset={c*(1-(score/100)*0.75)}
          style={{filter:`drop-shadow(0 0 8px ${color}60)`,transition:"stroke-dashoffset 1s"}}/>
      </svg>
      <div style={{position:"absolute",top:"28%",left:"50%",transform:"translateX(-50%)",textAlign:"center"}}>
        <div style={{fontSize:32,fontWeight:800,color,fontFamily:mono,lineHeight:1}}>{score}</div>
        <div style={{fontSize:9,fontWeight:700,color,letterSpacing:"0.12em",marginTop:2,fontFamily:mono}}>{label}</div>
      </div>
    </div>
  );
};

const FactorCard = ({factor}) => {
  const pos = factor.impact==="positive";
  const clr = pos?"#00ff87":"#ff3d5a";
  const icons = {three_point:"🎯",cold_shooters:"❄️",hot_shooter:"🔥",fouls:"⚠️",free_throws:"🏀",turnovers:"💨",own_turnovers:"🧈",offensive_rebounds:"💪",run_history:"⚡",bench:"🪑",paint:"🎨",lead_ft_weakness:"🧱",efficiency:"📊",star_player:"⭐"};
  return (
    <div style={{background:pos?"rgba(0,255,135,0.04)":"rgba(255,61,90,0.04)",border:`1px solid ${pos?"rgba(0,255,135,0.15)":"rgba(255,61,90,0.15)"}`,borderRadius:10,padding:"12px 14px",marginBottom:8}}>
      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
        <span style={{fontSize:16}}>{icons[factor.type]||"📋"}</span>
        <span style={{fontSize:12,fontWeight:700,color:clr,fontFamily:mono}}>{factor.title}</span>
        <span style={{marginLeft:"auto",fontSize:10,fontWeight:600,color:"rgba(255,255,255,0.4)",background:"rgba(255,255,255,0.05)",padding:"2px 8px",borderRadius:4,fontFamily:mono}}>{factor.stat}</span>
      </div>
      <p style={{margin:0,fontSize:12.5,lineHeight:1.55,color:"rgba(255,255,255,0.7)",fontFamily:sans}}>{factor.detail}</p>
    </div>
  );
};


// ─── MAIN APP ───────────────────────────────────────────────────────────────
export default function ComebackRadar() {
  const [games, setGames] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  const [recent, setRecent] = useState([]);
  const [analyses, setAnalyses] = useState({});
  const [selectedGame, setSelectedGame] = useState(null);
  const [narratives, setNarratives] = useState({});
  const [loadingNarrative, setLoadingNarrative] = useState({});
  const [status, setStatus] = useState("loading");
  const [lastUpdate, setLastUpdate] = useState(null);
  const [countdown, setCountdown] = useState(POLL_INTERVAL/1000);
  const [debugLog, setDebugLog] = useState([]);
  const [showDebug, setShowDebug] = useState(false);
  const narrativeRequested = useRef({});

  const fetchData = useCallback(async () => {
    setStatus("loading");
    setCountdown(POLL_INTERVAL/1000);
    
    const raw = await fetchLiveGamesFromClaude(setDebugLog);
    if (!raw) { setStatus("error"); return; }

    const liveGames = (raw.live||[]).map(transformToGameObject).filter(Boolean);
    setGames(liveGames);
    setUpcoming(raw.upcoming||[]);
    setRecent(raw.recent||[]);
    setLastUpdate(new Date());

    if (liveGames.length === 0) {
      setStatus("no-games");
      setAnalyses({});
      return;
    }

    const results = {};
    liveGames.forEach(g => {
      const a = analyzeComeback(g);
      if (a) results[g.id] = a;
    });
    setAnalyses(results);

    const sorted = Object.entries(results).sort((a,b)=>b[1].comebackScore-a[1].comebackScore);
    if (sorted.length > 0) {
      setSelectedGame(prev => results[prev] ? prev : sorted[0][0]);
    }
    setStatus(Object.keys(results).length > 0 ? "live" : "no-games");
    
    // Clear old narratives on data refresh so they regenerate
    setNarratives({});
    narrativeRequested.current = {};
  }, []);

  useEffect(() => {
    fetchData();
    const id = setInterval(fetchData, POLL_INTERVAL);
    return () => clearInterval(id);
  }, [fetchData]);

  useEffect(() => {
    const id = setInterval(() => setCountdown(p => Math.max(0, p-1)), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!selectedGame || !analyses[selectedGame] || narratives[selectedGame] || narrativeRequested.current[selectedGame]) return;
    narrativeRequested.current[selectedGame] = true;
    setLoadingNarrative(p=>({...p,[selectedGame]:true}));
    generateNarrative(analyses[selectedGame]).then(text => {
      if (text) setNarratives(p=>({...p,[selectedGame]:text}));
      setLoadingNarrative(p=>({...p,[selectedGame]:false}));
    });
  }, [selectedGame, analyses]);

  const sel = selectedGame ? analyses[selectedGame] : null;
  const sorted = Object.entries(analyses).sort((a,b)=>b[1].comebackScore-a[1].comebackScore);
  const sColor = {loading:"#ffc800",live:"#00ff87",error:"#ff3d5a","no-games":"rgba(255,255,255,0.3)"};
  const sText = {loading:"SEARCHING...",live:`${sorted.length} TRACKED`,error:"ERROR","no-games":"SCANNING"};

  return (
    <div style={{minHeight:"100vh",background:"#0a0b0f",color:"white",fontFamily:sans}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,100..1000;1,9..40,100..1000&family=JetBrains+Mono:wght@400;500;600;700;800&display=swap');
        @keyframes pulse{0%,100%{opacity:1}50%{opacity:0.3}}
        @keyframes fadeIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
        @keyframes shimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
        @keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
        *{box-sizing:border-box}::-webkit-scrollbar{width:4px}::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.1);border-radius:4px}
      `}</style>

      {/* Header */}
      <div style={{padding:"20px 24px 14px",borderBottom:"1px solid rgba(255,255,255,0.05)"}}>
        <div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
          <div style={{width:36,height:36,borderRadius:10,background:"linear-gradient(135deg,#ff3d5a,#ff7a00)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:18,boxShadow:"0 4px 20px rgba(255,61,90,0.3)"}}>⚡</div>
          <div>
            <h1 style={{margin:0,fontSize:20,fontWeight:800,letterSpacing:"-0.02em",background:"linear-gradient(135deg,#fff,rgba(255,255,255,0.7))",WebkitBackgroundClip:"text",WebkitTextFillColor:"transparent"}}>COMEBACK RADAR</h1>
            <p style={{margin:0,fontSize:10,fontWeight:600,color:"rgba(255,255,255,0.3)",letterSpacing:"0.15em",fontFamily:mono}}>NCAAMB · AUTO-REFRESH</p>
          </div>
          <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
            <span style={{fontSize:10,color:"rgba(255,255,255,0.25)",fontFamily:mono}}>{countdown}s</span>
            <div style={{display:"flex",alignItems:"center",gap:6,background:`${sColor[status]}12`,border:`1px solid ${sColor[status]}30`,borderRadius:20,padding:"4px 12px"}}>
              {status==="loading"?(
                <span style={{width:8,height:8,border:`2px solid ${sColor.loading}`,borderTopColor:"transparent",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
              ):(
                <span style={{width:6,height:6,borderRadius:"50%",background:sColor[status],animation:status==="live"?"pulse 2s infinite":"none"}}/>
              )}
              <span style={{fontSize:10,fontWeight:700,color:sColor[status],fontFamily:mono,letterSpacing:"0.1em"}}>{sText[status]}</span>
            </div>
            <button onClick={()=>{fetchData();}} style={{all:"unset",cursor:"pointer",fontSize:10,fontWeight:600,color:"rgba(255,255,255,0.4)",fontFamily:mono,padding:"4px 10px",borderRadius:6,border:"1px solid rgba(255,255,255,0.1)"}}>REFRESH</button>
            <button onClick={()=>setShowDebug(p=>!p)} style={{all:"unset",cursor:"pointer",fontSize:10,fontWeight:600,color:"rgba(255,255,255,0.2)",fontFamily:mono,padding:"4px 10px",borderRadius:6,border:"1px solid rgba(255,255,255,0.06)"}}>
              {showDebug?"HIDE":"DEBUG"}
            </button>
          </div>
        </div>
        {lastUpdate && <div style={{fontSize:9,color:"rgba(255,255,255,0.2)",fontFamily:mono,marginTop:6,paddingLeft:48}}>Updated: {lastUpdate.toLocaleTimeString()}</div>}
        
        {/* Debug panel */}
        {showDebug && (
          <div style={{marginTop:10,padding:"10px 12px",background:"rgba(255,255,255,0.02)",borderRadius:8,border:"1px solid rgba(255,255,255,0.06)",maxHeight:150,overflowY:"auto"}}>
            <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,0.3)",fontFamily:mono,marginBottom:6}}>DEBUG LOG</div>
            {debugLog.length===0 ? (
              <div style={{fontSize:10,color:"rgba(255,255,255,0.2)",fontFamily:mono}}>No logs yet...</div>
            ) : debugLog.map((line,i)=>(
              <div key={i} style={{fontSize:10,color:line.includes("error")||line.includes("Error")||line.includes("fail")?"#ff3d5a":"rgba(255,255,255,0.35)",fontFamily:mono,lineHeight:1.6}}>{line}</div>
            ))}
          </div>
        )}
      </div>

      {/* Main */}
      <div style={{display:"flex",height:"calc(100vh - 100px)"}}>
        {/* Left */}
        <div style={{width:360,minWidth:300,borderRight:"1px solid rgba(255,255,255,0.05)",padding:"16px 14px",overflowY:"auto"}}>
          
          {status==="loading" && games.length===0 && (
            <div style={{textAlign:"center",padding:"40px 20px"}}>
              <div style={{width:32,height:32,border:"3px solid rgba(255,200,0,0.3)",borderTopColor:"#ffc800",borderRadius:"50%",animation:"spin 0.8s linear infinite",margin:"0 auto 16px"}}/>
              <div style={{fontSize:13,color:"rgba(255,255,255,0.4)"}}>Claude is searching the web...</div>
              <div style={{fontSize:11,color:"rgba(255,255,255,0.2)",marginTop:4}}>Finding live NCAAMB scores & stats</div>
            </div>
          )}

          {status==="error" && (
            <div style={{textAlign:"center",padding:"24px 16px",background:"rgba(255,61,90,0.04)",borderRadius:12,border:"1px solid rgba(255,61,90,0.1)",marginBottom:16}}>
              <div style={{fontSize:24,marginBottom:8}}>⚠️</div>
              <div style={{fontSize:13,color:"#ff3d5a"}}>Data fetch failed</div>
              <div style={{fontSize:11,color:"rgba(255,255,255,0.3)",marginTop:4}}>Retrying in {countdown}s — tap DEBUG for details</div>
            </div>
          )}

          {/* Comeback scenarios */}
          {sorted.length > 0 && (
            <>
              <div style={{fontSize:9,fontWeight:700,color:"#ff3d5a",letterSpacing:"0.18em",marginBottom:10,paddingLeft:4,fontFamily:mono,display:"flex",alignItems:"center",gap:6}}>
                <span style={{width:6,height:6,borderRadius:"50%",background:"#ff3d5a",animation:"pulse 2s infinite"}}/>
                LIVE COMEBACK SCENARIOS
              </div>
              {sorted.map(([id,analysis])=>{
                const game = games.find(g=>g.id===id);
                if (!game) return null;
                const trail = analysis.teams[analysis.trailing];
                const lead = analysis.teams[analysis.leading];
                const clr = analysis.comebackScore>=70?"#00ff87":analysis.comebackScore>=55?"#7cff00":analysis.comebackScore>=40?"#ffc800":analysis.comebackScore>=25?"#ff7a00":"#ff3d5a";
                const pL = analysis.isOT?"OT":analysis.isFirstHalf?"1H":"2H";
                return (
                  <button key={id} onClick={()=>setSelectedGame(id)} style={{
                    all:"unset",cursor:"pointer",display:"block",width:"100%",boxSizing:"border-box",
                    background:selectedGame===id?`linear-gradient(135deg,${clr}08,${clr}04)`:"rgba(255,255,255,0.02)",
                    border:selectedGame===id?`1px solid ${clr}40`:"1px solid rgba(255,255,255,0.06)",
                    borderRadius:12,padding:"14px 16px",marginBottom:10,transition:"all 0.2s"
                  }}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                      <div>
                        <div style={{fontSize:9,fontWeight:700,color:"#ff3d5a",letterSpacing:"0.15em",fontFamily:mono,marginBottom:4}}>LIVE · {pL} {analysis.clock}</div>
                        <div style={{display:"flex",alignItems:"baseline",gap:8}}>
                          <span style={{fontSize:14,fontWeight:700,color:"rgba(255,255,255,0.5)"}}>{trail?.abbreviation}</span>
                          <span style={{fontSize:22,fontWeight:800,fontFamily:mono,color:"rgba(255,255,255,0.4)"}}>{game.score[analysis.trailing]}</span>
                          <span style={{color:"rgba(255,255,255,0.2)"}}>—</span>
                          <span style={{fontSize:22,fontWeight:800,fontFamily:mono,color:"rgba(255,255,255,0.85)"}}>{game.score[analysis.leading]}</span>
                          <span style={{fontSize:14,fontWeight:700,color:"rgba(255,255,255,0.85)"}}>{lead?.abbreviation}</span>
                        </div>
                        <span style={{fontSize:11,color:"rgba(255,255,255,0.3)"}}>{trail?.name} down {analysis.deficit}</span>
                      </div>
                      <div style={{textAlign:"center"}}>
                        <div style={{fontSize:28,fontWeight:800,color:clr,fontFamily:mono,lineHeight:1}}>{analysis.comebackScore}</div>
                        <div style={{fontSize:8,fontWeight:700,color:"rgba(255,255,255,0.3)",letterSpacing:"0.12em",fontFamily:mono}}>COMEBACK</div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </>
          )}

          {sorted.length===0 && status!=="loading" && (
            <div style={{textAlign:"center",padding:"24px 16px",background:"rgba(255,255,255,0.02)",borderRadius:12,border:"1px solid rgba(255,255,255,0.05)",marginBottom:16}}>
              <div style={{fontSize:28,marginBottom:8}}>📡</div>
              <div style={{fontSize:13,color:"rgba(255,255,255,0.3)"}}>
                {games.length > 0 ? "Live games found but no 3+ point deficits" : "No live NCAAMB games right now"}
              </div>
              <div style={{fontSize:11,color:"rgba(255,255,255,0.2)",marginTop:4}}>Auto-checking every 90s</div>
            </div>
          )}

          {upcoming.length>0 && (
            <>
              <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,0.25)",letterSpacing:"0.18em",marginBottom:10,marginTop:20,paddingLeft:4,fontFamily:mono}}>UPCOMING</div>
              {upcoming.map((g,i)=>(
                <div key={i} style={{background:"rgba(255,255,255,0.02)",border:"1px solid rgba(255,255,255,0.05)",borderRadius:10,padding:"11px 14px",marginBottom:8}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontSize:13,fontWeight:700}}>{g.away_name||g.away} <span style={{color:"rgba(255,255,255,0.25)",fontSize:11}}>@</span> {g.home_name||g.home}</span>
                    <span style={{fontSize:10,fontWeight:600,color:"rgba(255,255,255,0.3)",fontFamily:mono}}>{g.time}</span>
                  </div>
                  {g.note && <div style={{fontSize:11,color:"rgba(255,255,255,0.25)",marginTop:2}}>{g.note}</div>}
                </div>
              ))}
            </>
          )}

          {recent.length>0 && (
            <>
              <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,0.2)",letterSpacing:"0.18em",marginBottom:10,marginTop:20,paddingLeft:4,fontFamily:mono}}>FINAL</div>
              {recent.map((g,i)=>(
                <div key={i} style={{background:"rgba(255,255,255,0.015)",border:"1px solid rgba(255,255,255,0.04)",borderRadius:8,padding:"8px 12px",marginBottom:5}}>
                  <span style={{fontSize:12,fontWeight:600,color:"rgba(255,255,255,0.4)"}}>
                    {g.away} {g.away_score??""} — {g.home} {g.home_score??""}
                  </span>
                  {g.note && <span style={{fontSize:10,color:"rgba(255,255,255,0.2)",marginLeft:8}}>{g.note}</span>}
                </div>
              ))}
            </>
          )}
        </div>

        {/* Right detail */}
        <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
          {sel ? (
            <div style={{animation:"fadeIn 0.3s ease-out"}}>
              <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",marginBottom:24}}>
                <div>
                  <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                    <span style={{fontSize:10,fontWeight:700,color:"rgba(255,255,255,0.3)",letterSpacing:"0.15em",fontFamily:mono}}>TRAILING TEAM</span>
                    {sel.isOT && <span style={{fontSize:9,fontWeight:700,color:"#ffc800",background:"rgba(255,200,0,0.1)",border:"1px solid rgba(255,200,0,0.2)",padding:"1px 8px",borderRadius:4,fontFamily:mono}}>OT</span>}
                    {sel.isFirstHalf && <span style={{fontSize:9,fontWeight:700,color:"#7cff00",background:"rgba(124,255,0,0.1)",border:"1px solid rgba(124,255,0,0.2)",padding:"1px 8px",borderRadius:4,fontFamily:mono}}>1ST HALF</span>}
                  </div>
                  <h2 style={{margin:0,fontSize:26,fontWeight:800}}>{sel.teams[sel.trailing]?.name}</h2>
                  <p style={{margin:"4px 0 0",fontSize:14,color:"rgba(255,255,255,0.4)"}}>
                    Down <strong style={{color:"#ff7a00"}}>{sel.deficit}</strong> to {sel.teams[sel.leading]?.name} · {sel.clock} left
                  </p>
                </div>
                <ScoreGauge score={sel.comebackScore}/>
              </div>

              <div style={{background:"linear-gradient(135deg,rgba(255,200,0,0.04),rgba(255,122,0,0.04))",border:"1px solid rgba(255,200,0,0.12)",borderRadius:12,padding:"16px 18px",marginBottom:24}}>
                <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
                  <span style={{fontSize:14}}>🧠</span>
                  <span style={{fontSize:10,fontWeight:700,color:"#ffc800",letterSpacing:"0.12em",fontFamily:mono}}>AI ANALYST TAKE</span>
                </div>
                {loadingNarrative[selectedGame]?(
                  <div style={{height:20,borderRadius:6,background:"linear-gradient(90deg,rgba(255,255,255,0.03),rgba(255,255,255,0.08),rgba(255,255,255,0.03))",backgroundSize:"200% 100%",animation:"shimmer 1.5s ease-in-out infinite"}}/>
                ):narratives[selectedGame]?(
                  <p style={{margin:0,fontSize:14,lineHeight:1.65,color:"rgba(255,255,255,0.8)",fontStyle:"italic"}}>"{narratives[selectedGame]}"</p>
                ):<p style={{margin:0,fontSize:13,color:"rgba(255,255,255,0.4)"}}>Generating analysis...</p>}
              </div>

              <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:24}}>
                {[
                  {l:"POSS LEFT",v:`~${sel.possessionsLeft}`,s:"estimated"},
                  {l:"POSS NEEDED",v:`~${sel.possessionsNeeded}`,s:"to close"},
                  {l:"TS%",v:`${(sel.trailStats.true_shooting_pct||0).toFixed(1)}%`,s:"trailing"},
                  {l:"BEST RUN",v:`${sel.trailStats.most_unanswered?.points||0}-0`,s:"this game"}
                ].map((st,i)=>(
                  <div key={i} style={{background:"rgba(255,255,255,0.02)",border:"1px solid rgba(255,255,255,0.06)",borderRadius:10,padding:"12px",textAlign:"center"}}>
                    <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,0.25)",letterSpacing:"0.12em",marginBottom:6,fontFamily:mono}}>{st.l}</div>
                    <div style={{fontSize:22,fontWeight:800,fontFamily:mono}}>{st.v}</div>
                    <div style={{fontSize:10,color:"rgba(255,255,255,0.2)",marginTop:2}}>{st.s}</div>
                  </div>
                ))}
              </div>

              <div style={{fontSize:10,fontWeight:700,color:"rgba(255,255,255,0.25)",letterSpacing:"0.15em",marginBottom:12,fontFamily:mono}}>
                FACTORS ({sel.factors.filter(f=>f.impact==="positive").length}+ / {sel.factors.filter(f=>f.impact==="negative").length}-)
              </div>
              {sel.factors.map((f,i)=><FactorCard key={i} factor={f}/>)}
            </div>
          ):(
            <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",textAlign:"center",gap:16}}>
              {status==="loading"?(
                <>
                  <div style={{width:48,height:48,border:"3px solid rgba(255,200,0,0.2)",borderTopColor:"#ffc800",borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
                  <div style={{fontSize:16,fontWeight:700,color:"rgba(255,255,255,0.4)"}}>Searching for live games...</div>
                  <div style={{fontSize:12,color:"rgba(255,255,255,0.2)"}}>Claude is scanning ESPN, CBS Sports, etc.</div>
                </>
              ):(
                <>
                  <div style={{fontSize:48}}>📡</div>
                  <div style={{fontSize:16,fontWeight:700,color:"rgba(255,255,255,0.35)"}}>Monitoring for comebacks</div>
                  <div style={{fontSize:13,color:"rgba(255,255,255,0.2)",maxWidth:400}}>
                    {games.length>0?"Live games found but no significant deficits yet.":"No live games right now. Checking again in "+countdown+"s."}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
