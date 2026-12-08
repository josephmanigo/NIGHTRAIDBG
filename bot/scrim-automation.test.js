import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { Events } from 'discord.js'

import {
  createInitialScrimSlots,
  createWaitlistContent,
  isScrimBanner,
  monitorScrimInitialization,
  installScrimAutomation,
} from './scrim-automation.js'
import {
  DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID,
  DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID,
  DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
  DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
  installScrimAnnouncementAutomation,
} from './scrim-announcements.js'

test('logs initialization failure without converting it into an unhandled rejection', async () => {
  const failure = new Error('Missing Access')
  const initialization = Promise.reject(failure)
  const reported = []

  const monitored = monitorScrimInitialization(initialization, (reason) => reported.push(reason))

  assert.equal(monitored, initialization)
  await assert.rejects(monitored, failure)
  await Promise.resolve()
  assert.deepEqual(reported, [failure])
})

test('starts every new scrim with all 25 slots available for registration', () => {
  assert.deepEqual(createInitialScrimSlots(), Array(25).fill(null))
})

test('does not render a wait-list message while nobody is waiting', () => {
  assert.equal(createWaitlistContent([]), null)
})

test('renders the wait list after a team overflows the registered slots', () => {
  const content = createWaitlistContent([
    {
      tag: 'NR',
      name: 'NIGHTRAID SHADOW',
    },
  ])

  assert.match(content, /^# WAIT LIST/m)
  assert.match(content, /W01\s+: NR\s+- NIGHTRAID SHADOW/)
})


test('releases only automatic reservations across restart and accepts both teams as normal signups', async (t) => {
  const cutover = Date.parse('2026-11-10T16:43:00Z')
  t.mock.method(Date, 'now', () => cutover + 60_000)
  const registrationId = '1260139820836065300'
  const cancellationId = '1344620122094174281'
  const boardId = '1260501981508669471'
  const lists = new Map([registrationId, cancellationId, boardId].map(id => [id, new Map()]))
  const client = new EventEmitter()
  client.user = { id: 'bot' }
  client.channels = { fetch: async id => ({
    isTextBased: () => true,
    messages: {
      fetch: async query => typeof query === 'string' ? lists.get(id).get(query) : lists.get(id),
      fetchPins: async () => ({ items: [] }),
    },
    send: async payload => {
      const message = { ...payload, id: String(lists.get(id).size + 1), author: client.user,
        embeds: [], edit: async update => Object.assign(message, update) }
      lists.get(id).set(message.id, message)
      return message
    },
  }) }
  function post(channelId, content, offset, replyTo) {
    const id = String(cutover + offset)
    lists.get(channelId).set(id, { id, channelId, content, createdTimestamp: cutover + offset,
      author: { id: '294888876940460033' }, attachments: new Map(), embeds: [],
      reference: replyTo ? { messageId: replyTo } : undefined })
    return id
  }
  post(registrationId, 'https://example.test/open.gif', -9000)
  post(registrationId, '🇵🇭 | OTHER - EXISTING TEAM', -8000)
  post(registrationId, '🇵🇭 | NR - NIGHTRAID ESPORTS', -7000)
  const { registeredTeamSource } = installScrimAutomation(client)
  client.emit(Events.ClientReady, client)
  const slots = snapshot => snapshot.teams.map(row => [row.slot_number, row.team_tag])
  assert.deepEqual(slots(await registeredTeamSource.readSnapshot()), [[3, 'OTHER']])

  const cancelId = post(cancellationId, 'CANCEL - APEX SYNDICATE', -6000)
  post(cancellationId, 'MINE - APXS - APEX SYNDICATE', -5000, cancelId)
  post(registrationId, '🇵🇭 | NR - NIGHTRAID ESPORTS', 1000)
  post(registrationId, '🇵🇭 | NR - NIGHTRAID ESPORTS', 2000)
  const snapshot = await registeredTeamSource.refreshSnapshot()
  assert.deepEqual(slots(snapshot), [[1, 'NR'], [2, 'APXS'], [3, 'OTHER']])
  assert.ok(snapshot.teams.every(team => team.source_message_id))
  assert.deepEqual(slots(await registeredTeamSource.refreshSnapshot()), slots(snapshot))

  post(registrationId, 'https://example.test/new.gif', 5000)
  post(registrationId, '🇵🇭 | FIRST - FIRST SIGNUP', 6000)
  post(registrationId, '🇵🇭 | APXS - APEX SYNDICATE', 7000)
  post(registrationId, '🇵🇭 | NR - NIGHTRAID ESPORTS', 8000)
  assert.deepEqual(slots(await registeredTeamSource.refreshSnapshot()), [[1, 'FIRST'], [2, 'APXS'], [3, 'NR']])
})

test('recognizes configured starter message ID and bot-posted starter GIFs while ignoring non-GIF bot posts', () => {
  const configuredStarter = {
    id: DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
    content: '',
    author: { id: 'someone-else' },
    attachments: new Map(),
    embeds: [],
  }
  assert.equal(isScrimBanner(configuredStarter, 'nightbuddy'), true)

  const botReuploadedGif = {
    id: 'bot-msg-1',
    content: '',
    author: { id: 'nightbuddy', bot: true },
    attachments: new Map([
      [
        'new-upload-id',
        {
          id: 'new-upload-id',
          name: 'NR_Starter.gif',
          contentType: 'image/gif',
          url: 'https://cdn.discordapp.com/attachments/1260139820836065300/new-upload-id/NR_Starter.gif',
        },
      ],
    ]),
    embeds: [],
  }
  assert.equal(isScrimBanner(botReuploadedGif, 'nightbuddy'), true)
  assert.equal(isScrimBanner({ ...botReuploadedGif, author: { id: 'other-bot', bot: true } }, 'nightbuddy'), false)

  const botPlainText = {
    id: 'bot-msg-2',
    content: 'Registration reminder',
    author: { id: 'nightbuddy', bot: true },
    attachments: new Map(),
    embeds: [],
  }
  assert.equal(isScrimBanner(botPlainText, 'nightbuddy'), false)
})

test('auto scrim announcement starter GIF opens a new scrim cycle and survives restart', async () => {
  const announcementId = DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID
  const registrationId = DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID
  const cancellationId = '1344620122094174281'
  const boardId = '1260501981508669471'
  // 2026-12-14 is Monday; 11:59 PH time is 03:59Z, 12:00 PH time is 04:00Z.
  let nowMs = Date.parse('2026-12-14T03:59:00.000Z')
  const lists = new Map([announcementId, registrationId, cancellationId, boardId].map((id) => [id, new Map()]))
  const client = new EventEmitter()
  client.user = { id: 'nightbuddy-bot', bot: true }
  client.token = 'mock-token'
  client.isReady = () => true

  function wrapMessage(message) {
    return {
      ...message,
      inGuild: () => true,
      react: async () => undefined,
      reply: async () => undefined,
      edit: async (update) => Object.assign(message, update),
      unpin: async () => undefined,
      reactions: { resolve: () => null },
    }
  }

  client.channels = {
    fetch: async (id) => ({
      id,
      guild: { premiumTier: 0 },
      isTextBased: () => true,
      messages: {
        fetch: async (query) => (typeof query === 'string' ? lists.get(id).get(query) : lists.get(id)),
        fetchPins: async () => ({ items: [] }),
      },
      send: async (payload) => {
        const message = wrapMessage({
          ...payload,
          id: String(nowMs + lists.get(id).size + 10),
          channelId: id,
          createdTimestamp: nowMs + lists.get(id).size + 10,
          author: client.user,
          attachments: new Map(),
          embeds: [],
          stickers: new Map(),
        })
        lists.get(id).set(message.id, message)
        client.emit(Events.MessageCreate, message)
        return message
      },
    }),
  }

  // Seed source announcement and source starter GIF messages from the previous week.
  lists.get(announcementId).set(DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID, wrapMessage({
    id: DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID,
    channelId: announcementId,
    createdTimestamp: nowMs - 7 * 86_400_000,
    author: { id: '294888876940460033', bot: false },
    content: '<a:calendar:1436064495939354634> **DATE:** December 7, 2026 (MONDAY)\n||@everyone||',
    attachments: new Map(),
    embeds: [],
    stickers: new Map(),
    client,
  }))
  lists.get(registrationId).set(DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID, wrapMessage({
    id: DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
    channelId: registrationId,
    createdTimestamp: nowMs - 7 * 86_400_000,
    author: { id: '294888876940460033', bot: false },
    content: '',
    attachments: new Map([
      [
        'seed-gif',
        {
          id: 'seed-gif',
          name: 'NR_Reg.gif',
          contentType: 'image/gif',
          size: 40_000,
          url: 'https://cdn.discordapp.com/attachments/1260139820836065300/seed-gif/NR_Reg.gif',
        },
      ],
    ]),
    embeds: [],
    stickers: new Map(),
    client,
  }))

  let uploadedStarterId = null
  const { registeredTeamSource } = installScrimAutomation(client)
  const announcements = installScrimAnnouncementAutomation(client, {
    env: {},
    now: () => new Date(nowMs),
    uploadAttachments: async (_client, channel, attachments, payload) => {
      const id = String(nowMs + 100)
      uploadedStarterId = id
      const message = wrapMessage({
        id,
        channelId: channel.id,
        createdTimestamp: nowMs + 100,
        author: client.user,
        content: payload.content ?? '',
        attachments: new Map(
          attachments.map((attachment, index) => [
            `reuploaded-${index}`,
            {
              ...attachment,
              id: `reuploaded-${index}`,
              url: `https://cdn.discordapp.com/attachments/${channel.id}/reuploaded-${index}/${attachment.name}`,
            },
          ]),
        ),
        embeds: [],
        stickers: new Map(),
      })
      lists.get(channel.id).set(id, message)
      client.emit(Events.MessageCreate, message)
      return message
    },
  })

  client.emit(Events.ClientReady, client)
  const beforeNoon = await registeredTeamSource.readSnapshot()
  assert.equal(beforeNoon.source.cycle_start_message_id, DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID)
  assert.equal(uploadedStarterId, null)

  // Advance clock to Monday 12:00 PM PH time and trigger the scheduled tick.
  nowMs = Date.parse('2026-12-14T04:00:00.000Z')
  await announcements.tick()
  const openedSnapshot = await registeredTeamSource.readSnapshot()
  assert.equal(openedSnapshot.source.registration_open, true)
  assert.equal(openedSnapshot.source.cycle_start_message_id, uploadedStarterId)

  // A team registers right after the automated starter GIF.
  const teamMessage = wrapMessage({
    id: String(nowMs + 200),
    channelId: registrationId,
    createdTimestamp: nowMs + 200,
    author: { id: 'player-1', bot: false },
    content: '🇵🇭 | NR - NIGHTRAID ESPORTS',
    attachments: new Map(),
    embeds: [],
    stickers: new Map(),
  })
  lists.get(registrationId).set(teamMessage.id, teamMessage)
  client.emit(Events.MessageCreate, teamMessage)

  const liveSnapshot = await registeredTeamSource.readSnapshot()
  assert.deepEqual(liveSnapshot.teams.map((row) => [row.slot_number, row.team_tag]), [[1, 'NR']])

  // Refresh/restart reconstructs the same bot-opened cycle and keeps the team slotted.
  const reconstructedSnapshot = await registeredTeamSource.refreshSnapshot()
  assert.equal(reconstructedSnapshot.source.registration_open, true)
  assert.equal(reconstructedSnapshot.source.cycle_start_message_id, uploadedStarterId)
  assert.deepEqual(reconstructedSnapshot.teams.map((row) => [row.slot_number, row.team_tag]), [[1, 'NR']])
})
