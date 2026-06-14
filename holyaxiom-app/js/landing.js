/**
 * HolyAxiom Landing Page — JS
 * Animates the live stats and types the receipt.
 */

// ── Animated counter ─────────────────────────────────────────────────────────

function animateCount(el, target, duration = 1400) {
  const start = performance.now();
  const update = (now) => {
    const progress = Math.min((now - start) / duration, 1);
    const eased    = 1 - Math.pow(1 - progress, 3);
    el.textContent = Math.round(eased * target).toLocaleString();
    if (progress < 1) requestAnimationFrame(update);
  };
  requestAnimationFrame(update);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {

  // Pull live-ish stats from localStorage (ProofLens writes these)
  const pkg = (() => {
    try { return JSON.parse(localStorage.getItem('holyaxiom-last-proof') ?? '{}'); } catch { return {}; }
  })();

  const momentCount  = pkg.momentCount ?? 0;
  const sessionCount = parseInt(localStorage.getItem('holyaxiom-session-count') ?? '0', 10);

  const elMoments  = document.getElementById('stat-moments');
  const elSessions = document.getElementById('stat-sessions');

  if (elMoments)  animateCount(elMoments,  momentCount || 0);
  if (elSessions) animateCount(elSessions, sessionCount || 0);

  // Typewriter effect on receipt if not already populated
  const receipt = document.getElementById('receipt-body');
  if (receipt && pkg.sessionId) {
    // Replace the static demo with actual last proof data
    const ts  = pkg.chain?.moments?.[0]?.timestamp ?? Date.now();
    const loc = pkg.chain?.moments?.[0]?.location;
    const sid = pkg.sessionId ?? 'demo-session';
    const score = Math.round(
      (pkg.chain?.moments ?? []).reduce((s,m) => s + (m.trustScore ?? 0), 0)
      / Math.max(pkg.momentCount ?? 1, 1)
    );

    const lat = loc ? `${Math.abs(loc.lat).toFixed(6)}°${loc.lat >= 0 ? 'N' : 'S'}` : '37.774900°N';
    const lon = loc ? `${Math.abs(loc.lon).toFixed(6)}°${loc.lon >= 0 ? 'E' : 'W'}` : '122.419400°W';
    const acc = loc ? Math.ceil(loc.accuracy_m) : 50;

    receipt.textContent = `  requires L1\n\n  at Time(${ts} ± 200ms)\n    from Clock("system-clock")\n\n  at Place(${lat}, ${lon} ± ${acc}m)\n    from GPS("gps-api")\n\n  captures Video(\n    hash: "${(pkg.recordingHash ?? 'a3f8d2c1e9b07654').slice(0,16)}…"\n  ) signed Device("ha-chip-abc1")\n\n  attested Score(${score})\n    by Chip("ha-chip-v1") level L1\n}`;

    const footer = document.querySelector('.receipt-check');
    if (footer) footer.textContent = `✓ Valid  •  Score ${score}/100  •  Level L1`;
  }

  // Scroll-triggered entrance animations
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('visible');
        observer.unobserve(e.target);
      }
    });
  }, { threshold: 0.1 });

  document.querySelectorAll('.pipeline-step, .level-card').forEach(el => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(20px)';
    el.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
    observer.observe(el);
  });

  // inject a tiny stylesheet for the visible class
  const style = document.createElement('style');
  style.textContent = '.visible { opacity: 1 !important; transform: none !important; }';
  document.head.appendChild(style);
});
