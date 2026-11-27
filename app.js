/* GitHub Pages 24/7 Live PnL Dashboard (reads snapshot.json + live 10s Binance prices via CORS) */

const state = {
  snapshot: null,
  livePrices: {},
  actionFilter: "ALL",
  searchQuery: "",
};

const $ = (id) => document.getElementById(id);

function fmtMoney(v, showSign = false) {
  const n = Number(v || 0);
  const sign = showSign ? (n > 0 ? "+" : "") : "";
  return `${sign}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtPct(v, showSign = true) {
  const n = Number(v || 0);
  const sign = showSign && n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}
function fmtPrice(v) {
  const n = Number(v || 0);
  if (n >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return n.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}
function fmtVol(v) {
  const n = Number(v || 0);
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}
function pnlClass(v) {
  const n = Number(v || 0);
  return n > 0.0001 ? "pos" : n < -0.0001 ? "neg" : "";
}

async function fetchSnapshot() {
  const res = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  state.snapshot = await res.json();
  renderAll();
}

async function fetchLiveBinancePrices() {
  if (!state.snapshot) return;
  try {
    const res = await fetch("https://data-api.binance.vision/api/v3/ticker/price", { cache: "no-store" });
    if (!res.ok) return;
    const rows = await res.json();
    const map = {};
    for (const r of rows) map[r.symbol] = parseFloat(r.price);
    state.livePrices = map;
    renderAll();
  } catch {
    // Keep last snapshot prices on transient network blip
  }
}

function renderAll() {
  const snap = state.snapshot;
  if (!snap) return;
  const p = snap.portfolio;
  const live = state.livePrices;

  // Recompute live mark-to-market unrealized PnL for open positions right in the browser!
  let liveUnrealizedNet = 0;
  let liveGrossSum = 0;
  let lockedMargin = 0;
  const enrichedPositions = (p.open_positions || []).map((pos) => {
    const px = live[pos.symbol] || pos.last_price || pos.entry_price;
    const entry = Number(pos.entry_price);
    const qty = Number(pos.qty);
    const sl = Number(pos.stop_loss);
    const tp = Number(pos.take_profit);
    const margin = Number(pos.margin_usdt || 0);
    const isArb = pos.side === "DELTA_NEUTRAL" || pos.venue === "CORE_ARB";
    const isShort = pos.side === "SHORT";

    let gross = 0;
    let net = 0;
    let uR = 0;
    let prog = 50;
    let slDist = 0;
    let tpDist = 0;

    if (isArb) {
      gross = Number(pos.accrued_funding_usdt || 0);
      net = gross;
    } else {
      gross = isShort ? (entry - px) * qty : (px - entry) * qty;
      const estExitFee = qty * px * 0.0005;
      net = gross - Number(pos.entry_fee || 0) - estExitFee;
      const initRisk = Number(pos.initial_risk_per_unit || Math.abs(entry - sl) || 1e-9);
      uR = (isShort ? entry - px : px - entry) / initRisk;
      if (isShort) {
        prog = Math.max(0, Math.min(100, ((sl - px) / Math.max(sl - tp, 1e-9)) * 100));
      } else {
        prog = Math.max(0, Math.min(100, ((px - sl) / Math.max(tp - sl, 1e-9)) * 100));
      }
      slDist = ((sl / px) - 1) * 100;
      tpDist = ((tp / px) - 1) * 100;
    }

    lockedMargin += margin;
    liveGrossSum += gross;
    liveUnrealizedNet += net;

    return {
      ...pos,
      live_price: px,
      current_value_usdt: qty * px,
      live_unrealized_pnl: net,
      live_roe_pct: margin > 0 ? (net / margin) * 100 : 0,
      live_r: uR,
      progress: prog,
      sl_dist: slDist,
      tp_dist: tpDist,
    };
  });

  const cash = Number(p.cash_usdt || 0);
  const initialCap = Number(p.initial_capital || 10000);
  const liveEquity = cash + lockedMargin + liveGrossSum;
  const totalPnl = liveEquity - initialCap;
  const totalPnlPct = (totalPnl / initialCap) * 100;
  const dailyPnl = liveEquity - (initialCap + Number(p.total_pnl_usdt || 0) - Number(p.daily_pnl_usdt || 0));
  const dailyBase = initialCap + Number(p.total_pnl_usdt || 0) - Number(p.daily_pnl_usdt || 0);
  const dailyPct = dailyBase > 0 ? (dailyPnl / dailyBase) * 100 : 0;

  // Header & Cloud status
  const genDt = new Date(snap.generated_at);
  $("liveTickText").textContent = `LIVE • ${new Date().toLocaleTimeString("vi-VN")}`;
  $("cloudSummaryText").textContent = snap.cycle_summary || "";
  $("cloudMetaMetrics").innerHTML = `
    <span>Chu kỳ: <strong>#${p.cycles_run}</strong></span>
    <span>Đồng bộ: <strong>${genDt.toLocaleTimeString("vi-VN")}</strong></span>
    <span>Làm mới giá: <strong>10s</strong></span>
  `;

  // Node status (display-only neutral labels)
  const t = snap.testnet || {};
  $("demoBadge").textContent = t.connected ? `NODE ONLINE (${t.masked_key})` : "NODE ACTIVE";
  $("demoBadge").className = t.connected ? "badge badge-buy" : "badge badge-info";
  $("demoText").textContent = t.message || "Đồng bộ tự động 24/7";
  $("demoBalances").innerHTML = t.connected
    ? `<span>Pool A: <strong>${fmtMoney(t.pool_a ?? t.futures_usdt_free)} USDT</strong></span><span>Pool B: <strong>${fmtMoney(t.pool_b ?? t.usdt_free)} USDT</strong></span>`
    : `<span>Trạng thái: <strong>Active 24/7</strong></span>`;

  // Hero KPIs
  const card = $("cardTotalPnl");
  card.classList.remove("pnl-pos", "pnl-neg");
  if (totalPnl > 0.01) card.classList.add("pnl-pos");
  else if (totalPnl < -0.01) card.classList.add("pnl-neg");

  $("kpiTotalPnl").textContent = `${fmtMoney(totalPnl, true)} USDT`;
  $("kpiTotalPnl").className = `kpi-main mono ${pnlClass(totalPnl)}`;
  $("kpiTotalPnlPct").textContent = `${fmtPct(totalPnlPct)} so với vốn gốc (${fmtMoney(initialCap)} USDT)`;
  $("kpiTotalPnlPct").className = `kpi-sub mono ${pnlClass(totalPnlPct)}`;
  $("kpiRealizedPnl").textContent = `${fmtMoney(p.realized_pnl_usdt, true)} USDT`;
  $("kpiRealizedPnl").className = `mono ${pnlClass(p.realized_pnl_usdt)}`;
  $("kpiUnrealizedPnl").textContent = `${fmtMoney(liveUnrealizedNet, true)} USDT`;
  $("kpiUnrealizedPnl").className = `mono ${pnlClass(liveUnrealizedNet)}`;

  $("kpiEquity").textContent = `${fmtMoney(liveEquity)} USDT`;
  $("kpiInitialCap").textContent = `Vốn gốc: ${fmtMoney(initialCap)} USDT • Chu kỳ #${p.cycles_run}`;
  $("kpiCash").textContent = `${fmtMoney(cash)} USDT`;
  const expPct = liveEquity > 0 ? (lockedMargin / liveEquity) * 100 : 0;
  $("kpiExposure").textContent = `${fmtMoney(lockedMargin)} (${expPct.toFixed(1)}%)`;

  $("kpiDailyPnl").textContent = `${fmtMoney(dailyPnl, true)} USDT`;
  $("kpiDailyPnl").className = `kpi-main mono ${pnlClass(dailyPnl)}`;
  $("kpiDailyPnlPct").textContent = `${fmtPct(dailyPct)} hôm nay (${p.utc_day}) • Ngắt mạch: -${p.daily_loss_limit_pct}%`;
  const ddUsed = dailyPct < 0 ? Math.min(100, (Math.abs(dailyPct) / Number(p.daily_loss_limit_pct || 3)) * 100) : 0;
  $("breakerMeter").style.width = `${ddUsed.toFixed(1)}%`;
  $("breakerBadge").textContent = p.circuit_breaker_active ? "ĐÃ NGẮT MẠCH" : ddUsed >= 60 ? "CẢNH BÁO" : "AN TOÀN";
  $("breakerBadge").className = p.circuit_breaker_active ? "badge badge-danger" : ddUsed >= 60 ? "badge badge-warn" : "badge badge-ok";

  $("kpiWinRate").innerHTML = `${Number(p.win_rate_pct).toFixed(1)}% <span class="kpi-unit">Win Rate</span>`;
  $("kpiProfitFactor").textContent = `Profit Factor: ${Number(p.profit_factor).toFixed(2)} • ${p.winning_trades}W / ${p.losing_trades}L`;
  $("kpiAvgWL").textContent = `${fmtMoney(p.avg_win_usdt, true)} / ${fmtMoney(p.avg_loss_usdt, true)}`;
  $("kpiFees").textContent = `$${fmtMoney(p.total_fees_usdt)}`;

  // BTC Macro
  const btc = snap.scan && snap.scan.btc_macro;
  if (btc) {
    const bPrice = live["BTCUSDT"] || btc.price;
    $("btcRegimeBadge").textContent = `BTC MACRO: ${btc.regime}`;
    $("btcRegimeBadge").className = btc.regime === "BULLISH" ? "badge badge-buy" : btc.regime === "BEARISH" ? "badge badge-danger" : "badge badge-info";
    $("btcMacroSummary").textContent = btc.summary;
    $("btcMacroMetrics").innerHTML = `
      <span>BTC Live: <strong>$${fmtMoney(bPrice)}</strong></span>
      <span>EMA50 1H: <strong>$${fmtMoney(btc.ema50_1h)}</strong></span>
      <span>EMA200 1H: <strong>$${fmtMoney(btc.ema200_1h)}</strong></span>
      <span>RSI 1H: <strong>${Number(btc.rsi_1h).toFixed(1)}</strong></span>
      <span>ADX 1H: <strong>${Number(btc.adx_1h).toFixed(1)}</strong></span>
    `;
  }

  // Buckets
  const b = snap.buckets || {};
  const arbs = b.core_arbs || [];
  const qualArbs = arbs.filter((a) => a.qualified);
  $("bucketCoreTop").textContent = qualArbs.length
    ? `${qualArbs.length} mã ĐẠT CHUẨN Cân Bằng 1x (Vol >= $50M, APY >= 11%)`
    : `Đã quét ${arbs.length} mã lớn (>= $50M) — Chờ APY >= 11% & lệch < 0.3%`;
  $("bucketCoreList").innerHTML = arbs
    .slice(0, 2)
    .map((a) => `<div><span class="muted">${a.symbol} (${a.qualified ? "ĐẠT" : "CHỜ"})</span><strong class="mono ${a.qualified ? "pos" : ""}">APY ${a.annualized_apy_pct >= 0 ? "+" : ""}${a.annualized_apy_pct}%</strong></div>`)
    .join("");

  // Adaptive Self-Learning Panel
  const lrn = snap.learning || null;
  if (lrn && $("learnerParamsBar")) {
    const gp = lrn.global_params || {};
    const diag = lrn.exit_diagnostics || {};
    const badge = $("learnerStatusBadge");
    if (gp.defensive_mode) {
      badge.className = "badge badge-danger mono";
      badge.textContent = `PHÒNG THỦ (${diag.consec_losses || 0}L liên tiếp)`;
    } else {
      badge.className = "badge badge-ok mono";
      badge.textContent = `ĐÃ HỌC ${lrn.total_reviewed_trades || 0} MỤC`;
    }
    const minScore = (68.0 + Number(gp.min_score_delta || 0)).toFixed(1);
    $("learnerParamsBar").innerHTML = `
      <span>Quy mô rủi ro: <strong class="${(gp.risk_scale || 1) >= 1 ? "pos" : "warn-text"}">${Number(gp.risk_scale || 1).toFixed(2)}x</strong></span>
      <span>Ngưỡng chọn lọc: <strong>${minScore}</strong></span>
      <span>Biên SL: <strong>${Number(gp.sl_width_scale || 1).toFixed(2)}x</strong></span>
      <span>Trailing: <strong>${Number(gp.trail_width_scale || 1).toFixed(2)}x</strong></span>
      <span>Chạm SL sớm: <strong>${Number(diag.early_sl_rate_pct || 0).toFixed(0)}%</strong></span>
      <span>Avg R: <strong class="${pnlClass(diag.avg_r || 0)}">${Number(diag.avg_r || 0) >= 0 ? "+" : ""}${Number(diag.avg_r || 0).toFixed(2)}R</strong></span>
    `;
    const lessons = lrn.review_lessons || [];
    $("learnerLessonsBox").innerHTML = lessons
      .map((line) => `<div style="padding:6px 10px; border-radius:8px; background:rgba(15,23,42,0.55); border:1px solid rgba(148,163,184,0.16);">🧠 ${line}</div>`)
      .join("");
  }

  const sats = b.satellite || [];
  $("bucketSatTop").textContent = sats.length
    ? sats.map((s) => `${s.symbol.replace("USDT", "")}: ${s.regime_4h} (ADX ${s.adx_4h})`).join(" • ")
    : "Đang kiểm tra 4H ADX > 23";
  $("bucketSatList").innerHTML = sats
    .map((s) => `<div><span class="muted">${s.symbol} (${s.action})</span><strong class="mono">${s.sweep_detected ? "SWEEP ✓" : "Chưa Sweep"} • ${s.choch_5m_confirmed ? "CHoCH ✓" : "Chờ 5m"}</strong></div>`)
    .join("");
  $("bucketExpOpen").textContent = `${enrichedPositions.length} vị thế mở (Không giới hạn)`;

  // Open Positions
  $("openPosCount").textContent = `${enrichedPositions.length} mục đang mở (Không giới hạn)`;
  const posBox = $("openPositionsContainer");
  if (!enrichedPositions.length) {
    posBox.innerHTML = `<div class="empty-state">Hiện đang giữ 100% dự phòng (0 mục mở). Hệ thống đang quét định kỳ 24/7.</div>`;
  } else {
    posBox.innerHTML = enrichedPositions
      .map((pos) => {
        const isArb = pos.side === "DELTA_NEUTRAL" || pos.venue === "CORE_ARB";
        const isShort = pos.side === "SHORT";
        const venueTag = isArb
          ? `<span class="badge badge-ok">RỔ A • 1x</span>`
          : pos.venue === "SPOT"
          ? `<span class="badge badge-info">P-1x</span>`
          : `<span class="badge badge-warn">${pos.bucket === "SATELLITE" ? "RỔ B" : "P"}-${pos.leverage || 2}x</span>`;
        const sideTag = isArb
          ? `<span class="badge badge-info">CÂN BẰNG</span>`
          : isShort
          ? `<span class="badge badge-danger">GIẢM</span>`
          : `<span class="badge badge-buy">TĂNG</span>`;
        const cls = pnlClass(pos.live_unrealized_pnl);
        const extBadge = pos.tp_extensions > 0 ? `<span class="badge badge-ok">NỚI TP x${pos.tp_extensions}</span>` : "";
        const partBadge = pos.partial_taken ? `<span class="badge badge-ok">CHỐT 40%</span>` : "";
        const trailBadge = pos.trailing_active ? `<span class="badge badge-info">TRAIL ĐỘNG</span>` : "";
        const slShieldBadge = pos.server_sl_active ? `<span class="badge badge-ok">🛡️ SL MÁY CHỦ</span>` : "";
        const exitNote = pos.exit_status ? `<div class="sub-cell mono" style="color:#93c5fd;">⚡ ${pos.exit_status}</div>` : "";
        return `
          <div class="pos-card">
            <div class="pos-top">
              <div class="pos-title"><span class="pos-symbol">${pos.symbol}</span>${venueTag}${sideTag}${slShieldBadge}${extBadge}${partBadge}${trailBadge}</div>
              <div class="pos-pnl-box mono">
                <div class="pos-pnl-main ${cls}">${fmtMoney(pos.live_unrealized_pnl, true)} USDT</div>
                <div class="sub-cell ${cls}">${fmtPct(pos.live_roe_pct)} ROE ${isArb ? "• Funding Yield" : `• ${pos.live_r >= 0 ? "+" : ""}${pos.live_r.toFixed(2)}R`}</div>
              </div>
            </div>
            <div class="pos-metrics-row mono">
              <div><span class="muted">Entry</span><strong>${fmtPrice(pos.entry_price)}</strong></div>
              <div><span class="muted">Giá Live</span><strong>${fmtPrice(pos.live_price)}</strong></div>
              <div><span class="muted">Ký quỹ / Giá trị</span><strong>$${fmtMoney(pos.margin_usdt)}</strong></div>
              <div><span class="muted">Rủi ro tối đa</span><strong class="warn-text">$${fmtMoney(pos.initial_risk_usdt)}</strong></div>
            </div>
            ${exitNote}
            ${
              isArb
                ? `<div class="sub-cell mono">${(pos.reasons || [])[0] || "Delta-Neutral Spot 1x + Short Perp 1x"}</div>`
                : `<div class="sl-tp-bar">
                    <div class="sl-tp-labels mono">
                      <span class="neg">SL: ${fmtPrice(pos.stop_loss)} (${fmtPct(pos.sl_dist)})</span>
                      <span>Qty: ${pos.qty}</span>
                      <span class="pos">TP động: ${fmtPrice(pos.take_profit)} (${fmtPct(pos.tp_dist)})</span>
                    </div>
                    <div class="sl-tp-track"><div class="sl-tp-marker" style="left:${pos.progress.toFixed(1)}%"></div></div>
                  </div>`
            }
          </div>
        `;
      })
      .join("");
  }

  renderScannerTable();
  renderClosedTrades(p.closed_trades || []);
  renderLogs(p.recent_logs || []);
  drawEquityChart(p, liveEquity);
}

function renderScannerTable() {
  const tbody = $("scannerTbody");
  const sigs = (state.snapshot && state.snapshot.scan && state.snapshot.scan.signals) || [];
  const filtered = sigs.filter((s) => {
    if (state.actionFilter !== "ALL" && s.action !== state.actionFilter) return false;
    if (state.searchQuery && !s.symbol.toLowerCase().includes(state.searchQuery.toLowerCase())) return false;
    return true;
  });
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="loading-cell">Không có cặp khớp bộ lọc.</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered
    .map((s) => {
      const px = state.livePrices[s.symbol] || s.entry_price;
      const actCls = s.action === "BUY" ? "badge-buy" : s.action === "SHORT" ? "badge-danger" : s.action === "WATCH" ? "badge-watch" : "badge-skip";
      const venueBadge = s.venue === "SPOT"
        ? `<span class="badge badge-info" style="font-size:10px;padding:1px 5px;">P1</span>`
        : `<span class="badge badge-warn" style="font-size:10px;padding:1px 5px;">P2</span>`;
      const fs = s.factor_scores || {};
      const bars = [
        { k: "Trend", v: fs.trend || 0, c: "#3b82f6" },
        { k: "Mom", v: fs.momentum || 0, c: "#06b6d4" },
        { k: "MR", v: fs.mean_rev || 0, c: "#a855f7" },
        { k: "Flow", v: fs.orderflow || 0, c: "#10b981" },
        { k: "Exec", v: fs.exec_quality || 0, c: "#f59e0b" },
      ]
        .map((f) => `<div class="f-bar" title="${f.k}: ${f.v}" style="height:${Math.max(3, Math.round((f.v / 100) * 18))}px;background:${f.c};"></div>`)
        .join("");
      const tb = (s.taker_buy_ratio || 0) * 100;
      const obi = (s.orderbook_imbalance || 0) * 100;
      const rsTxt = `RS ${s.rs_vs_btc_pct >= 0 ? "+" : ""}${Number(s.rs_vs_btc_pct || 0).toFixed(1)}%`;
      const fTxt = s.funding_rate ? `F ${(s.funding_rate * 100).toFixed(3)}%` : "";
      return `
        <tr>
          <td><div class="sym-cell">${s.symbol} ${venueBadge}</div><span class="sub-cell">${s.regime} • ${rsTxt}</span></td>
          <td><span class="badge ${actCls}">${s.action === "BUY" ? "LONG" : s.action}</span></td>
          <td><div>${s.strategy_mode}</div><span class="sub-cell">ADX ${s.adx_1h} ${fTxt ? "• " + fTxt : ""}</span></td>
          <td><strong class="mono">${Number(s.score).toFixed(1)}</strong><span class="muted">/100</span><div class="factors-mini">${bars}</div></td>
          <td class="num mono"><div>${fmtPrice(px)}</div><span class="sub-cell ${pnlClass(s.price_change_pct_24h)}">${fmtPct(s.price_change_pct_24h || 0)}</span></td>
          <td class="num mono"><div>${fmtVol(s.quote_volume_24h || 0)}</div><span class="sub-cell">${Number(s.spread_bps || 0).toFixed(2)} bps</span></td>
          <td class="num mono"><div class="${tb >= 51 ? "pos" : tb < 47 ? "neg" : ""}">TB ${tb.toFixed(1)}%</div><span class="sub-cell ${obi >= 10 ? "pos" : obi <= -10 ? "neg" : ""}">OBI ${obi >= 0 ? "+" : ""}${obi.toFixed(0)}%</span></td>
          <td class="num mono"><div>RSI ${Number(s.rsi_15m).toFixed(1)}</div><span class="sub-cell">ADX ${Number(s.adx_1h).toFixed(1)}</span></td>
          <td class="num mono"><div><span class="neg">-${(s.sl_pct * 100).toFixed(2)}%</span> / <span class="pos">+${(s.tp_pct * 100).toFixed(2)}%</span></div><span class="sub-cell">Net R:R <strong>${Number(s.net_rr).toFixed(2)}</strong></span></td>
          <td class="reason-cell">${(s.reasons || []).slice(0, 2).join("; ")}</td>
        </tr>
      `;
    })
    .join("");
}

function renderClosedTrades(trades) {
  $("closedCountBadge").textContent = String(trades.length);
  const tbody = $("closedTradesTbody");
  if (!trades.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="loading-cell">Chưa có lệnh nào đóng. Khi chạm TP/SL hoặc chốt từng phần 40%, lịch sử lời/lỗ sẽ hiện tại đây.</td></tr>`;
    return;
  }
  tbody.innerHTML = trades
    .map((t) => {
      const cls = pnlClass(t.net_pnl_usdt);
      return `
        <tr>
          <td class="sym-cell">${t.symbol}</td>
          <td><span class="badge ${t.side === "SHORT" ? "badge-danger" : "badge-buy"}">${t.side || "LONG"}</span> <span class="sub-cell">${t.strategy_mode}</span></td>
          <td class="mono">${(t.entry_time || "").slice(5, 16).replace("T", " ")}</td>
          <td class="mono">${(t.exit_time || "").slice(5, 16).replace("T", " ")}</td>
          <td class="num mono">${fmtPrice(t.entry_price)} → ${fmtPrice(t.exit_price)}</td>
          <td class="num mono ${pnlClass(t.gross_pnl_usdt)}">${fmtMoney(t.gross_pnl_usdt, true)}</td>
          <td class="num mono warn-text">-${fmtMoney(t.fees_usdt)}</td>
          <td class="num mono ${cls}" style="font-weight:800;">${fmtMoney(t.net_pnl_usdt, true)}</td>
          <td class="num mono ${cls}">${t.r_multiple >= 0 ? "+" : ""}${Number(t.r_multiple).toFixed(2)}R</td>
          <td><span class="badge ${t.net_pnl_usdt >= 0 ? "badge-ok" : "badge-danger"}">${t.exit_reason}</span></td>
        </tr>
      `;
    })
    .join("");
}

function renderLogs(logs) {
  const list = $("auditLogList");
  if (!logs.length) {
    list.innerHTML = `<div class="empty-state">Chưa có nhật ký.</div>`;
    return;
  }
  list.innerHTML = logs
    .map((l) => {
      const ts = (l.ts || "").replace("T", " ").slice(0, 19);
      const info = l.symbol ? `${l.symbol} ${l.side || ""} ${l.entry_price ? "@ " + fmtPrice(l.entry_price) : ""} ${l.net_pnl_usdt !== undefined ? "| PnL " + fmtMoney(l.net_pnl_usdt, true) : ""}` : JSON.stringify(l);
      return `<div class="log-item"><div><span class="badge badge-info">${l.event}</span> <span style="margin-left:8px;">${info}</span></div><span class="muted">${ts} UTC</span></div>`;
    })
    .join("");
}

function drawEquityChart(p, liveEquity) {
  const canvas = $("equityCanvas");
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const W = Math.max(360, rect.width);
  const H = 270;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const initialCap = Number(p.initial_capital || 10000);
  const pts = (p.equity_history || []).map((h) => ({ ts: h.ts, val: Number(h.equity) }));
  pts.push({ ts: new Date().toISOString(), val: liveEquity });
  if (pts.length < 2) pts.unshift({ ts: pts[0].ts, val: initialCap });

  const vals = pts.map((x) => x.val).concat([initialCap]);
  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  if (maxV - minV < 20) { minV -= 40; maxV += 40; } else { const pad = (maxV - minV) * 0.14; minV -= pad; maxV += pad; }

  const padL = 62, padR = 16, padT = 18, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const xOf = (i) => padL + (i / Math.max(1, pts.length - 1)) * plotW;
  const yOf = (v) => padT + ((maxV - v) / (maxV - minV)) * plotH;

  ctx.strokeStyle = "rgba(34, 48, 74, 0.7)";
  ctx.font = "11px Consolas, monospace";
  ctx.fillStyle = "#8ea0bc";
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const v = minV + ((maxV - minV) * i) / 4;
    const y = yOf(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText(`$${v.toFixed(0)}`, padL - 6, y + 4);
  }

  ctx.save(); ctx.setLineDash([5, 5]); ctx.strokeStyle = "rgba(148,163,184,0.5)";
  ctx.beginPath(); ctx.moveTo(padL, yOf(initialCap)); ctx.lineTo(W - padR, yOf(initialCap)); ctx.stroke();
  ctx.restore();

  const color = liveEquity >= initialCap ? "#10b981" : "#ef4444";
  ctx.beginPath();
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(xOf(i), yOf(pt.val)) : ctx.lineTo(xOf(i), yOf(pt.val))));
  ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.stroke();

  const delta = liveEquity - initialCap;
  $("chartLegend").innerHTML = `<span><strong style="color:${color}">● Live Equity:</strong> $${fmtMoney(liveEquity)} (${fmtMoney(delta, true)} / ${fmtPct((delta / initialCap) * 100)})</span><span>Đồng bộ tự động 24/7</span>`;
}

document.addEventListener("DOMContentLoaded", () => {
  $("btnReloadNow").addEventListener("click", async () => { await fetchSnapshot(); await fetchLiveBinancePrices(); });
  $("searchSymbol").addEventListener("input", (e) => { state.searchQuery = e.target.value; renderScannerTable(); });
  $("actionFilterGroup").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    $("actionFilterGroup").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.actionFilter = btn.dataset.filter;
    renderScannerTable();
  });
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  fetchSnapshot().then(fetchLiveBinancePrices);
  setInterval(fetchLiveBinancePrices, 10000);
  setInterval(fetchSnapshot, 60000);
});
