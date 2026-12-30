// Delad spellogik. En fråga identifieras av sessionens starttid och frågans index.
export const POINTS = [10, 8, 6, 4, 2];
export const LATE = { id: 'team_late', name: 'Sent anslutna', color: '#64748b' };

export function sameTurn(a, b) {
    return !!a && !!b && a.createdAt === b.createdAt && a.gameState === b.gameState &&
        a.currentBoardIndex === b.currentBoardIndex && a.currentClueIndex === b.currentClueIndex;
}

export function acceptsPlayers(s) {
    return s && s.gameState !== 'finished' &&
        !(s.gameState === 'revealing' && s.currentBoardIndex === s.boards.length - 1);
}

// En lagindelning ryms i den befintliga sessionsskrivningen. Inga elevsvar eller
// inloggningsuppgifter i listan. Äldre sessioner har teamId i spelardokumentet.
export function assigned(s, p) {
    if (!p) return null;
    const id = s.roster ? s.roster[p.id]?.teamId : p.teamId;
    if (s.teams.some(t => t.id === id)) return { ...p, teamId: id };
    return { ...p, teamId: s.gameState === 'lobby' ? null : LATE.id };
}

export function rosterOf(players) {
    return Object.fromEntries(players.filter(p => !p.banned && p.teamId)
        .map(p => [p.id, { teamId: p.teamId, name: p.name }]));
}

// Räkna exakt träff på båda skärmarna först när facit finns. Manuell
// rättning har företräde. Ett upplåst svar är inte ett inlämnat svar.
export function grade(answer, solution, override) {
    if (!answer?.locked || !POINTS[answer.clueIndex]) return null;
    const key = String(solution ?? '').trim().toLowerCase();
    const status = override ?? answer.status ?? answer.correct ??
        (key !== '' && String(answer.text ?? '').trim().toLowerCase() === key);
    const max = Math.ceil(POINTS[answer.clueIndex] / 2 ** (answer.unlockCount || 0));
    const points = status === 'minus' ? -5 : status === true ? max : 0;
    return { ...answer, correct: status === true, status, points };
}

export function scorecard(s, players, solutions) {
    const personal = {}, teams = {};
    for (const p of players) {
        if (p.banned) continue;
        const { teamId } = assigned(s, p);
        const points = solutions.reduce((sum, key, i) =>
            sum + (grade(p.answers?.[i], key)?.points ?? 0), 0);
        personal[p.id] = { points, teamId };
        const team = teams[teamId] ??= { total: 0, count: 0 };
        team.total += points;
        team.count++;
    }
    for (const t of Object.values(teams)) t.score = Math.round(t.total / t.count * 10) / 10;
    return { personal, teams };
}

export function answerPatch(expected, current, me, uid, previous, text) {
    const index = expected.currentBoardIndex;
    const answer = me?.answers?.[index];
    if (!sameTurn(expected, current) || current.gameState !== 'playing' ||
        !me || me.uid !== uid || me.banned || !!answer?.locked !== !!previous?.locked ||
        (answer?.unlockCount ?? 0) !== (previous?.unlockCount ?? 0) ||
        (text === null) !== !!answer?.locked) {
        throw new Error('Spelet eller svaret har ändrats. Kontrollera aktuell ledtråd.');
    }
    const unlock = text === null;
    return {
        [`answers.${index}`]: {
            text: unlock ? '' : text, locked: !unlock, clueIndex: current.currentClueIndex,
            unlockCount: (answer?.unlockCount ?? 0) + (unlock ? 1 : 0),
            correct: null, status: null, points: 0
        }
    };
}
