import assert from 'node:assert/strict';
import test from 'node:test';
import { hashPassword, signToken, verifyPassword, verifyToken } from './auth.js';
import { PastoStore } from './db.js';

test('auth password hashing and token verification', () => {
  const hash = hashPassword('segredo123');
  assert.equal(verifyPassword('segredo123', hash), true);
  assert.equal(verifyPassword('errada', hash), false);

  const token = signToken('user-1', 'thales');
  const payload = verifyToken(token);
  assert.equal(payload?.userId, 'user-1');
  assert.equal(payload?.username, 'thales');
  assert.equal(verifyToken(token + 'x'), null);
});

test('server roles, default member profile, channels, and messages', () => {
  const store = new PastoStore(':memory:');

  const owner = store.createUser('dono', 'Dono', hashPassword('1234'));
  const friend = store.createUser('amigo', 'Amigo', hashPassword('1234'));

  const server = store.createServer('Casa', owner.id);
  assert.equal(store.getMemberRole(server.id, owner.id), 'owner');

  const initialChannels = store.listServerChannels(server.id);
  assert.equal(initialChannels.length, 2);
  assert.ok(initialChannels.some((c) => c.type === 'text' && c.name === 'geral'));
  assert.ok(initialChannels.some((c) => c.type === 'voice' && c.name === 'Voz Geral'));

  // Joining via invite strictly assigns 'member'
  const joinedRole = store.joinServerAsMember(server.id, friend.id);
  assert.equal(joinedRole, 'member');
  assert.equal(store.getMemberRole(server.id, friend.id), 'member');

  // Owner promotes member to admin and back; cannot demote owner
  assert.equal(store.updateMemberRole(server.id, friend.id, 'admin'), true);
  assert.equal(store.getMemberRole(server.id, friend.id), 'admin');
  assert.equal(store.updateMemberRole(server.id, friend.id, 'member'), true);
  assert.equal(store.getMemberRole(server.id, friend.id), 'member');
  assert.equal(store.updateMemberRole(server.id, owner.id, 'member'), false);

  // Messages only allowed on text channels
  const textChan = initialChannels.find((c) => c.type === 'text')!;
  const voiceChan = initialChannels.find((c) => c.type === 'voice')!;

  const msg = store.createMessage(textChan.id, friend.id, 'Olá pessoal!');
  assert.ok(msg);
  assert.equal(msg.content, 'Olá pessoal!');
  assert.equal(msg.role, 'member');

  assert.equal(store.createMessage(voiceChan.id, friend.id, 'Não deveria'), undefined);
  assert.equal(store.listMessages(textChan.id).length, 1);
});
