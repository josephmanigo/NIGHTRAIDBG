import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Events, MessageFlags } from 'discord.js'
import {
  announcementAllowsMentions,
  announcementDateLabel,
  announcementMessageSignature,
  DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID,
  DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID,
  DEFAULT_SCRIM_ANNOUNCEMENT_TIME,
  DEFAULT_SCRIM_ANNOUNCEMENT_TIMEZONE,
  DEFAULT_SCRIM_ANNOUNCEMENT_WEEKDAY,
  DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
  DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
  installScrimAnnouncementAutomation,
  isValidRunKey,
  loadScrimAnnouncementConfig,
  nextScheduledRunKey,
  replaceAnnouncementDate,
  scheduledRunKey,
  SCRIM_ANNOUNCEMENT_TEST_COMMAND,
} from './scrim-announcements.js'

const mondayNoonSchedule = {
  timezone: 'Asia/Manila',
  weekday: 'Monday',
  time: '12:00',
}

test('loads NIGHTRAID Monday 12:00 PM defaults and configured Discord IDs', () => {
  const config = loadScrimAnnouncementConfig({})
  assert.equal(config.timezone, DEFAULT_SCRIM_ANNOUNCEMENT_TIMEZONE)
  assert.equal(config.weekday, DEFAULT_SCRIM_ANNOUNCEMENT_WEEKDAY)
  assert.equal(config.time, DEFAULT_SCRIM_ANNOUNCEMENT_TIME)
  assert.equal(config.allowMentions, true)
  assert.equal(config.groups.length, 1)
  assert.equal(config.groups[0].enabled, true)
  assert.equal(config.groups[0].channelId, DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID)
  assert.deepEqual(config.groups[0].messageIds, [DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID])
  assert.deepEqual(config.groups[0].dateMessageIds, [DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID])
  assert.deepEqual(config.groups[0].afterMessages, [
    {
      channelId: DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
      sourceChannelId: DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
      messageId: DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
      allowMentions: false,
    },
  ])
})

test('matches Monday at 12:00 PM Philippine time and ignores other minutes or weekdays', () => {
  // 2026-08-03 is Monday; 12:00 Asia/Manila is 04:00:00Z.
  assert.equal(
    scheduledRunKey(new Date('2026-08-03T04:00:00.000Z'), mondayNoonSchedule),
    '2026-08-03',
  )
  assert.equal(
    scheduledRunKey(new Date('2026-08-03T03:59:59.000Z'), mondayNoonSchedule),
    null,
  )
  assert.equal(
    scheduledRunKey(new Date('2026-08-03T04:01:00.000Z'), mondayNoonSchedule),
    null,
  )
  assert.equal(
    scheduledRunKey(new Date('2026-08-04T04:00:00.000Z'), mondayNoonSchedule),
    null,
  )
})

test('computes the next Monday date and validates calendar run keys', () => {
  assert.equal(
    nextScheduledRunKey(new Date('2026-08-04T04:00:00.000Z'), mondayNoonSchedule),
    '2026-08-10',
  )
  assert.equal(
    nextScheduledRunKey(new Date('2026-08-03T01:00:00.000Z'), mondayNoonSchedule),
    '2026-08-03',
  )
  assert.equal(isValidRunKey('2026-08-03'), true)
  assert.equal(isValidRunKey('2026-02-31'), false)
  assert.equal(isValidRunKey('08-03-2026'), false)
})

test('updates the DATE line while preserving existing NIGHTRAID emojis and weekday casing', () => {
  const label = announcementDateLabel('2026-08-03')
  assert.equal(label, 'August 3, 2026 (Monday)')

  const source = [
    '# <a:emoji_95:1499391444413321248> NIGHTRAID SCRIMMAGE <:NIGHTRAID:1259926194862821561>',
    '<a:calendar:1436064495939354634> **DATE:** July 27, 2026 (MONDAY)',
    '<a:emoji_157:1259806144080248894> **TIME:** 10:00 PM PH Time',
    '<a:pinned:1240329558033436722> **ROUNDS:** 4 Rounds | 1SB-1DV-2SI',
    'Date of registration: opens at 12:00 PM',
    '||@everyone||',
  ].join('\n')

  assert.equal(
    replaceAnnouncementDate(source, label),
    [
      '# <a:emoji_95:1499391444413321248> NIGHTRAID SCRIMMAGE <:NIGHTRAID:1259926194862821561>',
      '<a:calendar:1436064495939354634> **DATE:** August 3, 2026 (MONDAY)',
      '<a:emoji_157:1259806144080248894> **TIME:** 10:00 PM PH Time',
      '<a:pinned:1240329558033436722> **ROUNDS:** 4 Rounds | 1SB-1DV-2SI',
      'Date of registration: opens at 12:00 PM',
      '||@everyone||',
    ].join('\n'),
  )
})

test('updates stylized bold Unicode DATE lines and trailing-emoji DATE lines cleanly', () => {
  const label = announcementDateLabel('2026-08-03')
  assert.equal(
    replaceAnnouncementDate(
      '<a:emoji_150:1258450242601484338> 𝐃𝐀𝐓𝐄: July 27, 2026 (Monday)',
      label,
    ),
    '<a:emoji_150:1258450242601484338> 𝐃𝐀𝐓𝐄: August 3, 2026 (Monday)',
  )
  assert.equal(
    replaceAnnouncementDate(
      '📅 **DATE:** July 27, 2026 <:NIGHTRAID:1259926194862821561>',
      label,
    ),
    '📅 **DATE:** August 3, 2026 (Monday)',
  )
})

test('allows mentions only on scheduled posts and suppresses mentions on /test', () => {
  assert.equal(announcementAllowsMentions(true, false), true)
  assert.equal(announcementAllowsMentions(true, true), false)
  assert.equal(announcementAllowsMentions(false, false), false)
})

test('deduplicates dated announcements, re-uploaded GIFs with new IDs, and direct media fallbacks', () => {
  const sourceAnnouncement = {
    content: '<a:calendar:1436064495939354634> **DATE:** July 27, 2026 (MONDAY)\n||@everyone||',
    attachments: new Map(),
    embeds: [],
  }
  const postedAnnouncement = {
    content: '<a:calendar:1436064495939354634> **DATE:** August 3, 2026 (MONDAY)\n||@everyone||',
    attachments: new Map(),
    embeds: [],
  }
  assert.equal(
    announcementMessageSignature(sourceAnnouncement, true),
    announcementMessageSignature(postedAnnouncement, true),
  )

  const sourceStarter = {
    content: '',
    attachments: new Map([
      [
        '111',
        {
          id: '111',
          name: 'NR_Reg.gif',
          url: 'https://cdn.discordapp.com/attachments/1260139820836065300/111/NR_Reg.gif?ex=old',
        },
      ],
    ]),
    embeds: [],
  }
  const reuploadedStarter = {
    content: '',
    attachments: new Map([
      [
        '999',
        {
          id: '999',
          name: 'NR_Reg.gif',
          url: 'https://cdn.discordapp.com/attachments/1260139820836065300/999/NR_Reg.gif?ex=new',
        },
      ],
    ]),
    embeds: [],
  }
  const directMediaStarter = {
    content: 'https://media.discordapp.net/attachments/1260139820836065300/111/NR_Reg.gif?ex=fresh',
    attachments: new Map(),
    embeds: [],
  }

  assert.equal(
    announcementMessageSignature(sourceStarter),
    announcementMessageSignature(reuploadedStarter),
  )
  assert.equal(
    announcementMessageSignature(sourceStarter),
    announcementMessageSignature(directMediaStarter),
  )
})

function createMockAnnouncementEnvironment(nowIso) {
  let currentNow = new Date(nowIso)
  const sentMessages = []
  const uploadedMessages = []
  const channels = new Map()

  function makeChannel(id, initialMessages = []) {
    const store = new Map(initialMessages.map((message) => [message.id, message]))
    const channel = {
      id,
      guild: { premiumTier: 0 },
      isTextBased: () => true,
      messages: {
        fetch: async (query) => {
          if (typeof query === 'string') {
            const found = store.get(query)
            if (!found) throw new Error(`Unknown Message ${query}`)
            return found
          }
          return store
        },
      },
      send: async (payload) => {
        const message = {
          id: `sent-${sentMessages.length + uploadedMessages.length + 1}`,
          channelId: id,
          author: client.user,
          createdTimestamp: currentNow.getTime(),
          content: payload.content ?? '',
          attachments: new Map(),
          embeds: [],
          stickers: new Map(),
          allowedMentions: payload.allowedMentions,
        }
        store.set(message.id, message)
        sentMessages.push({ channelId: id, payload, message })
        return message
      },
    }
    channels.set(id, { channel, store })
    return channel
  }

  const client = new EventEmitter()
  client.user = { id: 'nightbuddy-bot', tag: 'NIGHTBUDDY#0001' }
  client.token = 'mock-token'
  client.channels = {
    fetch: async (id) => {
      const entry = channels.get(id)
      if (!entry) throw new Error(`Unknown Channel ${id}`)
      return entry.channel
    },
  }

  makeChannel(DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID, [
    {
      id: DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID,
      channelId: DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID,
      author: { id: '294888876940460033' },
      createdTimestamp: Date.parse('2026-07-27T04:00:00.000Z'),
      content: [
        '# NIGHTRAID MONDAY SCRIM',
        '<a:calendar:1436064495939354634> **DATE:** July 27, 2026 (MONDAY)',
        '||@everyone||',
      ].join('\n'),
      attachments: new Map(),
      embeds: [],
      stickers: new Map(),
      client,
    },
  ])

  makeChannel(DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID, [
    {
      id: DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
      channelId: DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
      author: { id: '294888876940460033' },
      createdTimestamp: Date.parse('2026-07-27T04:00:01.000Z'),
      content: '',
      attachments: new Map([
        [
          'orig-attachment',
          {
            id: 'orig-attachment',
            name: 'NR_Starter.gif',
            contentType: 'image/gif',
            size: 50_000,
            url: 'https://cdn.discordapp.com/attachments/1260139820836065300/orig-attachment/NR_Starter.gif?ex=sig',
          },
        ],
      ]),
      embeds: [],
      stickers: new Map(),
      client,
    },
  ])

  const uploadAttachments = async (_client, channel, attachments, payload) => {
    const id = `uploaded-${sentMessages.length + uploadedMessages.length + 1}`
    const reuploaded = new Map(
      attachments.map((attachment, index) => [
        `new-att-${id}-${index}`,
        {
          ...attachment,
          id: `new-att-${id}-${index}`,
          url: `https://cdn.discordapp.com/attachments/${channel.id}/new-att-${id}-${index}/${attachment.name}?ex=new`,
        },
      ]),
    )
    const message = {
      id,
      channelId: channel.id,
      author: client.user,
      createdTimestamp: currentNow.getTime(),
      content: payload.content ?? '',
      attachments: reuploaded,
      embeds: [],
      stickers: new Map(),
      allowedMentions: payload.allowedMentions,
    }
    channels.get(channel.id).store.set(id, message)
    uploadedMessages.push({ channelId: channel.id, attachments, payload, message })
    return message
  }

  return {
    client,
    sentMessages,
    uploadedMessages,
    uploadAttachments,
    setNow: (iso) => {
      currentNow = new Date(iso)
    },
    getNow: () => currentNow,
  }
}

test('scheduled Monday 12:00 PM run posts announcement with mentions and starter GIF once, deduplicating across restarts', async () => {
  const env = createMockAnnouncementEnvironment('2026-08-03T04:00:05.000Z')
  const firstInstance = installScrimAnnouncementAutomation(env.client, {
    env: {},
    now: env.getNow,
    uploadAttachments: env.uploadAttachments,
  })

  await firstInstance.tick()
  assert.equal(env.sentMessages.length, 1)
  assert.equal(env.sentMessages[0].channelId, DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID)
  assert.match(env.sentMessages[0].payload.content, /\*\*DATE:\*\* August 3, 2026 \(MONDAY\)/)
  assert.deepEqual(env.sentMessages[0].payload.allowedMentions, {
    parse: ['everyone', 'roles', 'users'],
    repliedUser: false,
  })

  assert.equal(env.uploadedMessages.length, 1)
  assert.equal(env.uploadedMessages[0].channelId, DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID)
  assert.deepEqual(env.uploadedMessages[0].payload.allowedMentions, {
    parse: [],
    repliedUser: false,
  })

  // Simulate bot restart within the same Monday 12:00 minute.
  env.setNow('2026-08-03T04:00:40.000Z')
  const restartedInstance = installScrimAnnouncementAutomation(env.client, {
    env: {},
    now: env.getNow,
    uploadAttachments: env.uploadAttachments,
  })
  await restartedInstance.tick()
  assert.equal(env.sentMessages.length, 1)
  assert.equal(env.uploadedMessages.length, 1)
})

test('/test enforces permissions, validates date, and posts announcement silently with starter GIF', async () => {
  const env = createMockAnnouncementEnvironment('2026-08-05T06:00:00.000Z')
  const automation = installScrimAnnouncementAutomation(env.client, {
    env: {},
    now: env.getNow,
    uploadAttachments: env.uploadAttachments,
  })

  function makeInteraction({ userId = '294888876940460033', date = null, isAdmin = false } = {}) {
    const replies = []
    const edits = []
    const interaction = {
      commandName: SCRIM_ANNOUNCEMENT_TEST_COMMAND.name,
      guildId: '1208444297926545489',
      guild: { ownerId: 'owner-1' },
      user: { id: userId },
      member: {
        permissions: { has: () => isAdmin },
        roles: [],
      },
      deferred: false,
      replied: false,
      isChatInputCommand: () => true,
      options: {
        getString: (name) => (name === 'date' ? date : null),
      },
      deferReply: async (payload) => {
        interaction.deferred = true
        replies.push({ deferred: true, ...payload })
      },
      reply: async (payload) => {
        interaction.replied = true
        replies.push(payload)
      },
      editReply: async (payload) => {
        edits.push(payload)
      },
    }
    return { interaction, replies, edits }
  }

  // Unauthorized regular user is rejected without posting anything.
  const unauthorized = makeInteraction({ userId: 'random-user', isAdmin: false })
  const unauthOutcome = await automation.handleInteraction(unauthorized.interaction)
  assert.equal(unauthOutcome.status, 'unauthorized')
  assert.equal(unauthorized.replies[0].flags, MessageFlags.Ephemeral)
  assert.equal(env.sentMessages.length, 0)
  assert.equal(env.uploadedMessages.length, 0)

  // Invalid date is rejected without posting anything.
  const invalidDate = makeInteraction({ date: '2026-02-31' })
  const invalidOutcome = await automation.handleInteraction(invalidDate.interaction)
  assert.equal(invalidOutcome.status, 'invalid_date')
  assert.match(invalidDate.edits[0].content, /Invalid date format/)
  assert.equal(env.sentMessages.length, 0)

  // Authorized user triggers manual /test with custom Monday date; mentions stay disabled.
  const valid = makeInteraction({ date: '2026-08-10' })
  const validOutcome = await automation.handleInteraction(valid.interaction)
  assert.equal(validOutcome.status, 'completed')
  assert.equal(env.sentMessages.length, 1)
  assert.match(env.sentMessages[0].payload.content, /\*\*DATE:\*\* August 10, 2026 \(MONDAY\)/)
  assert.deepEqual(env.sentMessages[0].payload.allowedMentions, {
    parse: [],
    repliedUser: false,
  })
  assert.equal(env.uploadedMessages.length, 1)
  assert.equal(env.uploadedMessages[0].channelId, DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID)
  assert.match(valid.edits[0].content, /Scheduler test for August 10, 2026 \(Monday\)/)
  assert.match(valid.edits[0].content, /1 announcement message\(s\) and 1 starter GIF message\(s\) posted/)
  assert.match(valid.edits[0].content, /Monday at 12:00 \(Asia\/Manila\)/)
})

test('wires /test into NIGHTRAID bot command definitions and dashboard announcements module', async () => {
  const botSource = await readFile(new URL('./nickname-bot.js', import.meta.url), 'utf8')
  const dashboardSource = await readFile(new URL('./dashboard-service.js', import.meta.url), 'utf8')

  assert.match(botSource, /SCRIM_ANNOUNCEMENT_TEST_COMMAND/)
  assert.match(botSource, /installScrimAnnouncementAutomation\(client/)
  assert.match(dashboardSource, /announcements:\s*\['announce',\s*'test'\]/)
})
