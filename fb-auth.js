/* ═══════════════════════════════════════════════════════════════════
   THE ACTION GROUP TRACKER — fb-auth.js
   Silent Firebase sign-in for every page, so the database rules can be
   locked to signed-in clients only ( ".read"/".write": "auth != null" ).

   Load order in each page <head>:
     firebase-app-compat.js
     firebase-database-compat.js
     firebase-auth-compat.js
     fb-auth.js              <- this file
     location-filter.js

   How it works — no page code changes needed:
     1. Wraps firebase.initializeApp. The moment a page starts the
        action-repo app, the database is put OFFLINE, so the page's
        listeners and writes queue up instead of being sent unsigned.
     2. Signs in anonymously (the sign-in is remembered on the device,
        so it normally happens once per phone).
     3. Puts the database back ONLINE. The SDK sends the sign-in token
        first, then replays everything that queued.
     4. Direct REST calls to the database (fetch) get the token added.

   Techs never see any of this. Their username/password login is separate
   and unchanged.
   ═══════════════════════════════════════════════════════════════════ */
(function () {
    'use strict';
    if (!window.firebase || !firebase.initializeApp || window.__apAuthInstalled) return;
    window.__apAuthInstalled = true;

    var PROJECT_ID = 'action-repo';
    var DB_HOST = 'action-repo-default-rtdb.firebaseio.com';
    var GIVE_UP_MS = 10000;          // never hold the page hostage
    var RELOAD_FLAG = 'ap_auth_reload';

    var resolveReady;
    var ready = new Promise(function (res) { resolveReady = res; });
    var started = false, online = false, lateSignIn = false;
    var authRef = null;

    window.AP_AUTH = {
        ready: ready,                                   // resolves true (signed in) or false (gave up)
        user: function () { return authRef && authRef.currentUser; },
        token: function () {
            return ready.then(function () {
                var u = authRef && authRef.currentUser;
                return u ? u.getIdToken() : null;
            }).catch(function () { return null; });
        }
    };

    function start(app) {
        if (started) return;
        started = true;

        var db;
        try { db = app.database(); db.goOffline(); } catch (e) { db = null; }

        function goOnline(signedIn) {
            if (online) return;
            online = true;
            try { if (db) db.goOnline(); } catch (e) {}
            resolveReady(!!signedIn);
        }

        if (!firebase.auth) {                            // auth SDK failed to load
            console.warn('[fb-auth] auth SDK missing — continuing unsigned');
            goOnline(false);
            return;
        }

        try { authRef = app.auth(); } catch (e) { goOnline(false); return; }

        var giveUp = setTimeout(function () {
            if (online) return;
            console.warn('[fb-auth] sign-in slow — continuing, will retry');
            lateSignIn = true;
            goOnline(false);
        }, GIVE_UP_MS);

        authRef.onAuthStateChanged(function (user) {
            if (user) {
                clearTimeout(giveUp);
                if (online && lateSignIn) {
                    /* We went online unsigned and the sign-in landed later.
                       Anything the page asked for in between may have been
                       refused, so load the page fresh — once. */
                    lateSignIn = false;
                    try {
                        if (!sessionStorage.getItem(RELOAD_FLAG)) {
                            sessionStorage.setItem(RELOAD_FLAG, '1');
                            location.reload();
                        }
                    } catch (e) {}
                    return;
                }
                try { sessionStorage.removeItem(RELOAD_FLAG); } catch (e) {}
                goOnline(true);
            } else {
                signIn(0);
            }
        });

        function signIn(attempt) {
            authRef.signInAnonymously().catch(function (err) {
                console.warn('[fb-auth] sign-in failed:', err && err.code);
                if (attempt < 4) setTimeout(function () { signIn(attempt + 1); }, 1500 * (attempt + 1));
            });
        }
    }

    /* 1 ── catch the page starting Firebase ─────────────────────────── */
    var origInit = firebase.initializeApp;
    firebase.initializeApp = function (config) {
        var app = origInit.apply(firebase, arguments);
        try {
            if (config && config.projectId === PROJECT_ID) start(app);
        } catch (e) { console.warn('[fb-auth]', e); }
        return app;
    };

    /* 4 ── add the token to direct REST reads of the database ───────── */
    if (window.fetch) {
        var origFetch = window.fetch;
        window.fetch = function (input, init) {
            var url = typeof input === 'string' ? input : (input && input.url) || '';
            if (url.indexOf('//' + DB_HOST + '/') === -1 || /[?&]auth=/.test(url) || typeof input !== 'string') {
                return origFetch.apply(this, arguments);
            }
            var self = this;
            return window.AP_AUTH.token().then(function (tok) {
                if (tok) url += (url.indexOf('?') === -1 ? '?' : '&') + 'auth=' + encodeURIComponent(tok);
                return origFetch.call(self, url, init);
            });
        };
    }
})();
