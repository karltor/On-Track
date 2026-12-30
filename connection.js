import { signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.10.0/firebase-auth.js";
import { onSnapshot } from "https://www.gstatic.com/firebasejs/12.10.0/firebase-firestore.js";

let signingIn;
async function restoreUser(auth) {
    await auth.authStateReady();
    if (auth.currentUser) return auth.currentUser;
    for (let attempt = 1; ; attempt++) {
        try {
            return (await signInAnonymously(auth)).user;
        } catch (error) {
            if (attempt === 3 || error.code !== 'auth/network-request-failed') throw error;
            await new Promise(resolve => setTimeout(resolve, 600 * attempt));
            if (auth.currentUser) return auth.currentUser;
        }
    }
}

// Vänta på sparad inloggning. Starta aldrig två samtidiga anonyma inloggningar.
// En timeout gäller den som väntar, så en sen inloggning kan fortfarande användas.
export async function ensureUser(auth) {
    signingIn ??= restoreUser(auth).finally(() => { signingIn = null; });
    let timer;
    try {
        return await Promise.race([signingIn, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Inloggningen tog för lång tid.')), 20000);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

// En enda, klickgenomsläpplig notis utanför sidans layout.
let toastTimer;
export function showToast(message) {
    const toast = document.getElementById('toast');
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    const hide = () => {
        if (toast.textContent === message) toast.hidden = true;
    };
    toastTimer = setTimeout(hide, 3500);
    return hide;
}

// En lyssnare per källa. Firestore sköter återanslutningen själv.
// Cache och lokala skrivningar får aldrig driva ett nytt spelsteg.
export function connection(auth, start, onStop) {
    const subs = new Set();
    const waiting = new Set();
    let stopped = false;
    let delay, hideNotice;
    function clearNotice() {
        clearTimeout(delay);
        delay = null;
        hideNotice?.();
        hideNotice = null;
    }
    function paint() {
        if (stopped) return;
        if (navigator.onLine && !waiting.size) return clearNotice();
        // Visa ingenting för normala anslutningar eller korta avbrott.
        if (!delay) delay = setTimeout(() => {
            hideNotice = showToast('Väntar på kontakt med spelet…');
        }, 1500);
    }
    function stop() {
        if (stopped) return;
        stopped = true;
        for (const unsubscribe of subs) unsubscribe();
        subs.clear();
        window.removeEventListener('online', paint);
        window.removeEventListener('offline', paint);
        clearNotice();
        onStop?.();
    }
    function fail(error) {
        if (stopped) return;
        console.error('Anslutningsfel', error);
        stop();
        const app = document.getElementById('app');
        app.innerHTML = '<div class="mx-auto text-center py-16"><p class="font-bold mb-4"></p>' +
            '<button onclick="location.reload()" class="bg-amber-400 text-slate-900 rounded-xl px-5 py-3 font-bold">Ladda om sidan</button></div>';
        app.querySelector('p').textContent = error.code === 'permission-denied'
            ? 'Du saknar åtkomst till spelet. Kontrollera din inloggning.'
            : 'Kontakten med spelet bröts. Kontrollera anslutningen och försök igen.';
    }
    function watch(ref, receive) {
        if (stopped) return;
        waiting.add(ref);
        paint();
        const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, snap => {
            if (stopped || !subs.has(unsubscribe)) return;
            if (snap.metadata.fromCache) waiting.add(ref);
            else waiting.delete(ref);
            paint();
            if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) receive(snap);
        }, fail);
        subs.add(unsubscribe);
        return () => {
            subs.delete(unsubscribe);
            waiting.delete(ref);
            unsubscribe();
            paint();
        };
    }
    window.addEventListener('online', paint);
    window.addEventListener('offline', paint);
    ensureUser(auth).then(user => {
        if (stopped) return;
        subs.add(onAuthStateChanged(auth, next => {
            if (next?.uid !== user.uid) fail(new Error('Inloggningen ändrades.'));
        }));
        start(user);
    }).catch(fail);
    return {
        watch, stop, fail,
        get stopped() { return stopped; },
        get ready() { return !stopped && navigator.onLine && waiting.size === 0; }
    };
}
