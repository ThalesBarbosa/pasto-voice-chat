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

test('profile avatars, channel tombstones, host claim/release, and snapshot sync', () => {
  const hostA = new PastoStore(':memory:');
  const owner = hostA.createUser('thales', 'Thales', hashPassword('minhasenha'));
  const friend = hostA.createUser('lucas', 'Lucas', hashPassword('outrasenha'));

  const updated = hostA.updateUserProfile(owner.id, {
    displayName: 'Thales O.',
    avatar: 'data:image/webp;base64,AAAA',
  });
  assert.equal(updated?.display_name, 'Thales O.');
  assert.equal(updated?.avatar, 'data:image/webp;base64,AAAA');

  const srv = hostA.createServer('Grupo', owner.id);
  hostA.joinServerAsMember(srv.id, friend.id);
  const chans = hostA.listServerChannels(srv.id);
  const textChan = chans.find((c) => c.type === 'text')!;
  const extraChan = hostA.createChannel(srv.id, 'temp', 'text');
  hostA.createMessage(textChan.id, friend.id, 'Fala galera!');
  hostA.upsertKnownHost('https://26.1.2.3:8443', 'Thales');

  // Host claim & release
  const claimed = hostA.claimHost(owner, 'https://26.1.2.3:8443');
  assert.equal(claimed.active_host_user_id, owner.id);
  assert.equal(claimed.active_host_username, 'thales');
  const released = hostA.releaseHost(owner.id);
  assert.equal(released.active_host_user_id, null);

  // Sync snapshot from Host A to Host B (fresh instance)
  const snapshot1 = hostA.exportSnapshot();
  const hostB = new PastoStore(':memory:');
  const imp1 = hostB.importSnapshot(snapshot1);
  assert.equal(imp1.users, 2);
  assert.equal(imp1.servers, 1);
  assert.equal(imp1.messages, 1);

  // Friend can log in on Host B with exact same password hash & has avatar + messages
  const syncedOwner = hostB.findUserByUsername('thales');
  assert.ok(syncedOwner);
  assert.equal(verifyPassword('minhasenha', syncedOwner.password_hash), true);
  assert.equal(syncedOwner.avatar, 'data:image/webp;base64,AAAA');
  assert.equal(hostB.listMessages(textChan.id).length, 1);
  assert.equal(hostB.listKnownHosts()[0]?.url, 'https://26.1.2.3:8443');

  // Re-importing identical snapshot is idempotent
  const impAgain = hostB.importSnapshot(snapshot1);
  assert.equal(impAgain.users + impAgain.servers + impAgain.channels + impAgain.messages, 0);

  // Channel deletion tombstone propagates
  assert.equal(hostA.deleteChannel(extraChan.id), true);
  const snapshot2 = hostA.exportSnapshot();
  hostB.importSnapshot(snapshot2);
  const bChannels = hostB.listServerChannels(srv.id);
  assert.equal(bChannels.some((c) => c.id === extraChan.id), false);
});
