/**
 * ProofLens — Auth System
 * Current: Gmail-based localStorage
 * Future:  Google OAuth / Firebase
 */

const DEV_EMAILS = ['gingaarcher11@gmail.com'];

class ProofLensAuth {

  // ─── Session ─────────────────────────────────────────────────────────────

  static getUser() {
    const raw = localStorage.getItem('prooflens_user');
    return raw ? JSON.parse(raw) : null;
  }

  static isLoggedIn() {
    return !!this.getUser();
  }

  static isDev() {
    const user = this.getUser();
    return user && DEV_EMAILS.includes(user.email);
  }

  // ─── Login / Signup ───────────────────────────────────────────────────────

  static login(email, name = '') {
    if (!email || !email.includes('@')) {
      throw new Error('Valid email required.');
    }
    const user = {
      email:     email.toLowerCase().trim(),
      name:      name || email.split('@')[0],
      loginAt:   Date.now(),
      sessionId: crypto.randomUUID(),
    };
    localStorage.setItem('prooflens_user', JSON.stringify(user));
    this._trackSignup(user);
    return user;
  }

  static logout() {
    localStorage.removeItem('prooflens_user');
    window.location.href = '/login.html';
  }

  // ─── Route guard ─────────────────────────────────────────────────────────

  static requireLogin(redirectTo = '/login.html') {
    if (!this.isLoggedIn()) {
      window.location.href = redirectTo;
      return false;
    }
    return true;
  }

  static requireDev() {
    if (!this.isDev()) {
      window.location.href = '/index.html';
      return false;
    }
    return true;
  }

  // ─── Analytics stub (future: Firebase) ───────────────────────────────────

  static _trackSignup(user) {
    const signups = JSON.parse(localStorage.getItem('prooflens_signups') || '[]');
    if (!signups.find(s => s.email === user.email)) {
      signups.push({ email: user.email, joinedAt: user.loginAt });
      localStorage.setItem('prooflens_signups', JSON.stringify(signups));
    }
  }

  static getAnalytics() {
    const signups = JSON.parse(localStorage.getItem('prooflens_signups') || '[]');
    return {
      totalUsers: signups.length,
      signups,
    };
  }
}

if (typeof module !== 'undefined') module.exports = ProofLensAuth;
