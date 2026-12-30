import test from 'node:test';
import assert from 'node:assert/strict';
import { grade, assigned, rosterOf, scorecard, acceptsPlayers, answerPatch, sameTurn } from '../game.js';

const s = {
    createdAt: 'A', gameState: 'playing', currentBoardIndex: 0, currentClueIndex: 0,
    teams: [{ id: 'a' }, { id: 'team_late' }], roster: { p: { teamId: 'a' } }, boards: [{}, {}]
};
const me = { id: 'p', uid: 'one', answers: {} };
const answer = answerPatch(s, s, me, me.uid, undefined, ' Is ')['answers.0'];

test('ett svar gäller bara just detta spel, denna fråga och denna ledtråd', () => {
    for (const change of [{ currentClueIndex: 1 }, { currentBoardIndex: 1 },
        { gameState: 'revealing' }, { createdAt: 'B' }]) {
        assert.equal(sameTurn(s, { ...s, ...change }), false);
        assert.throws(() => answerPatch(s, { ...s, ...change }, me, me.uid, undefined, 'salt'));
    }
    assert.throws(() => answerPatch(s, s, { ...me, banned: true }, me.uid, undefined, 'salt'));
    assert.throws(() => answerPatch(s, s, me, 'another', undefined, 'salt'));
});

test('två flikar kan inte dubbelregistrera, återanvända eller låsa upp samma svar två gånger', () => {
    const locked = { ...me, answers: { 0: answer } };
    assert.throws(() => answerPatch(s, s, locked, me.uid, undefined, 'salt'));
    const open = answerPatch(s, s, locked, me.uid, answer, null)['answers.0'];
    assert.equal(grade(open, 'is'), null);
    const changed = { ...me, answers: { 0: open } };
    assert.throws(() => answerPatch(s, s, changed, me.uid, answer, null));
    const retry = answerPatch(s, s, changed, me.uid, open, 'is')['answers.0'];
    assert.equal(grade(retry, 'is').points, 5);
    assert.throws(() => answerPatch(s, s, { ...me, answers: { 0: retry } }, me.uid, answer, null));
});

test('alla nivåer, rättning, straff, avrundning och uteblivet svar', () => {
    for (const [clueIndex, points] of [10, 8, 6, 4, 2].entries()) {
        assert.equal(grade({ ...answer, clueIndex }, 'is').points, points);
        assert.equal(grade({ ...answer, clueIndex, unlockCount: 2 }, 'is').points, Math.ceil(points / 4));
    }
    assert.equal(grade(answer, 'vatten').points, 0);
    assert.equal(grade(answer, 'vatten', true).points, 10);
    assert.equal(grade({ ...answer, status: false }, 'is').points, 0);
    assert.equal(grade({ ...answer, status: 'minus' }, 'is').points, -5);
    assert.equal(grade(undefined, 'is'), null);
    assert.equal(grade({ ...answer, locked: false, points: 10 }, 'is'), null);
});

test('rätt lag och resultat även för sena spelare, bannade och elever som inte gissat', () => {
    const players = [
        { ...me, answers: { 0: answer, 1: { ...answer, status: 'minus' } } },
        { id: 'q' }, { id: 'r' }, { id: 'x', banned: true }, { id: 'late' }
    ];
    const roster = rosterOf(players.slice(0, 4).map(p => ({ ...p, teamId: 'a', name: p.id })));
    assert.equal(Object.keys(roster).length, 3);
    const game = { ...s, roster };
    assert.equal(assigned(game, players[4]).teamId, 'team_late');
    assert.equal(assigned({ ...game, gameState: 'lobby' }, players[4]).teamId, null);
    const result = scorecard(game, players, ['is', 'te']);
    assert.deepEqual(result.teams.a, { total: 5, count: 3, score: 1.7 });
    assert.equal(result.personal.x, undefined);
    assert.equal(result.personal.q.points, 0);
    assert.equal(result.teams.team_late.count, 1);
});

test('anslutning stängs när sista facit visas', () => {
    assert.equal(acceptsPlayers(s), true);
    assert.equal(acceptsPlayers({ ...s, gameState: 'revealing' }), true);
    assert.equal(acceptsPlayers({ ...s, currentBoardIndex: 1, gameState: 'revealing' }), false);
    assert.equal(acceptsPlayers({ ...s, gameState: 'finished' }), false);
});
