import {
  ApplicationCommandOptionType,
  Events,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js'
import { canAnnounce } from './announce.js'
import { sendDiscordAttachments } from './discord-upload.js'
import { NIGHTRAID_ADMIN_DISCORD_IDS } from './production-contract.js'

export const DEFAULT_SCRIM_ANNOUNCEMENT_TIMEZONE = 'Asia/Manila'
export const DEFAULT_SCRIM_ANNOUNCEMENT_WEEKDAY = 'Monday'
export const DEFAULT_SCRIM_ANNOUNCEMENT_TIME = '12:00'
export const DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID = '1247440502005960779'
export const DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID = '1574281358010880171'
export const DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID = '1260139820836065300'
export const DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID = '1579490637458448466'

const TEST_COMMAND_NAME = 'test'
const WEEKDAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]
const WEEKDAYS = new Set(WEEKDAY_NAMES)
const DISCORD_ATTACHMENT_URL =
  /https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/[^\s]+/gi
const LEADING_DETAIL_PREFIX =
  /^([\t ]*(?:(?:>|#{1,3}|[-•])[\t ]+)?(?:\*{1,2}|_{1,2})?[\t ]*)(?:(?:<a?:[^>\r\n]+>|:[A-Z0-9_]+:|\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)[\t ]*)?/iu
const UPPERCASE_WEEKDAY_PATTERN =
  /\((?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)\)/

export const SCRIM_ANNOUNCEMENT_TEST_COMMAND = Object.freeze({
  name: TEST_COMMAND_NAME,
  description: 'Test the weekly NIGHTRAID scrim announcement and starter GIF flow now.',
  options: [
    {
      name: 'date',
      description: 'Optional date (YYYY-MM-DD). Defaults to today in real time.',
      type: ApplicationCommandOptionType.String,
      required: false,
    },
  ],
})

function envValue(environment, name, fallback = '') {
  return environment[name]?.trim() || fallback
}

function parseBoolean(name, raw, fallback = false) {
  if (!raw) return fallback
  if (/^(?:1|true|yes|on)$/i.test(raw)) return true
  if (/^(?:0|false|no|off)$/i.test(raw)) return false
  throw new Error(`${name} must be true or false.`)
}

function splitIds(raw) {
  return String(raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function timeParts(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  if (!match) throw new Error('SCRIM_ANNOUNCEMENT_TIME must use 24-hour HH:MM format.')
  return { hour: match[1], minute: match[2] }
}

export function loadScrimAnnouncementConfig(environment = process.env) {
  const enabled = parseBoolean(
    'SCRIM_ANNOUNCEMENT_ENABLED',
    envValue(environment, 'SCRIM_ANNOUNCEMENT_ENABLED'),
    true,
  )
  const timezone = envValue(
    environment,
    'SCRIM_ANNOUNCEMENT_TIMEZONE',
    envValue(environment, 'ANNOUNCEMENT_TIMEZONE', DEFAULT_SCRIM_ANNOUNCEMENT_TIMEZONE),
  )
  const weekday = envValue(
    environment,
    'SCRIM_ANNOUNCEMENT_WEEKDAY',
    envValue(environment, 'ANNOUNCEMENT_WEEKDAY', DEFAULT_SCRIM_ANNOUNCEMENT_WEEKDAY),
  )
  const time = envValue(
    environment,
    'SCRIM_ANNOUNCEMENT_TIME',
    envValue(environment, 'ANNOUNCEMENT_TIME', DEFAULT_SCRIM_ANNOUNCEMENT_TIME),
  )
  if (!WEEKDAYS.has(weekday)) {
    throw new Error('SCRIM_ANNOUNCEMENT_WEEKDAY must be a full English weekday name.')
  }
  timeParts(time)

  const allowMentions = parseBoolean(
    'SCRIM_ANNOUNCEMENT_ALLOW_MENTIONS',
    envValue(
      environment,
      'SCRIM_ANNOUNCEMENT_ALLOW_MENTIONS',
      envValue(environment, 'ANNOUNCEMENT_ALLOW_MENTIONS'),
    ),
    true,
  )
  const channelId = envValue(
    environment,
    'SCRIM_ANNOUNCEMENT_CHANNEL_ID',
    DEFAULT_SCRIM_ANNOUNCEMENT_CHANNEL_ID,
  )
  const messageIds = splitIds(
    envValue(
      environment,
      'SCRIM_ANNOUNCEMENT_MESSAGE_IDS',
      DEFAULT_SCRIM_ANNOUNCEMENT_MESSAGE_ID,
    ),
  )
  const dateMessageIdsRaw = envValue(environment, 'SCRIM_ANNOUNCEMENT_DATE_MESSAGE_IDS')
  const dateMessageIds = dateMessageIdsRaw ? splitIds(dateMessageIdsRaw) : [...messageIds]
  const registrationChannelId = envValue(
    environment,
    'SCRIM_REGISTRATION_CHANNEL_ID',
    DEFAULT_SCRIM_REGISTRATION_CHANNEL_ID,
  )
  const starterGifMessageId = envValue(
    environment,
    'SCRIM_STARTER_GIF_MESSAGE_ID',
    DEFAULT_SCRIM_STARTER_GIF_MESSAGE_ID,
  )
  const starterGifSourceChannelId = envValue(
    environment,
    'SCRIM_STARTER_GIF_SOURCE_CHANNEL_ID',
    registrationChannelId,
  )

  return {
    timezone,
    weekday,
    time,
    allowMentions,
    groups: [
      {
        label: 'NIGHTRAID SCRIM',
        enabled: enabled && Boolean(channelId) && messageIds.length > 0,
        channelId,
        messageIds,
        dateMessageIds,
        afterMessages:
          registrationChannelId && starterGifMessageId
            ? [
                {
                  channelId: registrationChannelId,
                  sourceChannelId: starterGifSourceChannelId,
                  messageId: starterGifMessageId,
                  allowMentions: false,
                },
              ]
            : [],
      },
    ],
  }
}

export function scheduledRunKey(date, { timezone, weekday, time }) {
  if (!WEEKDAYS.has(weekday)) {
    throw new Error('SCRIM_ANNOUNCEMENT_WEEKDAY must be a full English weekday name.')
  }
  const expected = timeParts(time)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
  if (
    part('weekday') !== weekday ||
    part('hour') !== expected.hour ||
    part('minute') !== expected.minute
  ) {
    return null
  }
  return `${part('year')}-${part('month')}-${part('day')}`
}

function localDateTime(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
  return {
    dateKey: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  }
}

export function nextScheduledRunKey(date, { timezone, weekday }) {
  if (!WEEKDAYS.has(weekday)) {
    throw new Error('SCRIM_ANNOUNCEMENT_WEEKDAY must be a full English weekday name.')
  }
  const local = localDateTime(date, timezone)
  const localWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'long',
  }).format(date)
  const daysUntilRun =
    (WEEKDAY_NAMES.indexOf(weekday) -
      WEEKDAY_NAMES.indexOf(localWeekday) +
      WEEKDAY_NAMES.length) %
    WEEKDAY_NAMES.length
  const [year, month, day] = local.dateKey.split('-').map(Number)
  const runDate = new Date(Date.UTC(year, month - 1, day + daysUntilRun, 12))
  return runDate.toISOString().slice(0, 10)
}

export function isValidRunKey(runKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(runKey)
  if (!match) return false
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12),
  )
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === runKey
}

export function announcementDateLabel(runKey, { uppercaseWeekday = false } = {}) {
  if (!isValidRunKey(runKey)) {
    throw new Error(`Invalid announcement run date: ${runKey}.`)
  }
  const [year, month, day] = runKey.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day, 12))
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    weekday: 'long',
  }).formatToParts(date)
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
  const weekday = uppercaseWeekday ? part('weekday').toUpperCase() : part('weekday')
  return `${part('month')} ${part('day')}, ${part('year')} (${weekday})`
}

function isAnnouncementDetailLine(line, label) {
  const withoutLeading = line.replace(LEADING_DETAIL_PREFIX, '').normalize('NFKC')
  return new RegExp(`^(?:\\*{1,2}|_{1,2})?${label}\\b`, 'i').test(withoutLeading)
}

function formatDateForLine(line, dateLabel) {
  if (!dateLabel || dateLabel === '<DATE>') return dateLabel
  if (!UPPERCASE_WEEKDAY_PATTERN.test(line)) return dateLabel
  return dateLabel.replace(/\(([A-Za-z]+)\)$/, (_match, weekday) => `(${weekday.toUpperCase()})`)
}

export function replaceAnnouncementDate(value, dateLabel) {
  if (!value || !dateLabel) return value
  return value
    .split(/\r?\n/)
    .map((line) => {
      if (!isAnnouncementDetailLine(line, 'DATE')) return line
      const prefixMatch = LEADING_DETAIL_PREFIX.exec(line)
      const prefixLength = prefixMatch ? prefixMatch[0].length : 0
      const afterLeading = line.slice(prefixLength)
      const colonOffset = afterLeading.indexOf(':')
      if (colonOffset < 0) return line
      const beforeColon = afterLeading.slice(0, colonOffset).normalize('NFKC')
      if (!/^(?:\*{1,2}|_{1,2})?DATE(?:\*{1,2}|_{1,2})?[\t ]*$/i.test(beforeColon)) {
        return line
      }
      const colonIndex = prefixLength + colonOffset
      const closingFormatting =
        /^(?:\*{1,2}|_{1,2})/.exec(line.slice(colonIndex + 1))?.[0] ?? ''
      const effectiveLabel = formatDateForLine(line.slice(colonIndex + 1), dateLabel)
      return `${line.slice(0, colonIndex + 1)}${closingFormatting} ${effectiveLabel}`
    })
    .join('\n')
}

export function announcementAllowsMentions(configured, force = false) {
  return Boolean(configured && !force)
}

function readableMessageSource(message) {
  const snapshot = [...(message.messageSnapshots?.values?.() ?? [])][0]
  if (!snapshot) return message
  const hasDirectPayload =
    Boolean(message.content?.trim()) ||
    (message.attachments?.size ?? 0) > 0 ||
    (message.embeds?.length ?? 0) > 0 ||
    (message.stickers?.size ?? 0) > 0
  return hasDirectPayload
    ? message
    : {
        ...snapshot,
        id: message.id,
        client: message.client,
        attachments: snapshot.attachments ?? new Map(),
        embeds: snapshot.embeds ?? [],
        stickers: snapshot.stickers ?? new Map(),
      }
}

function plainEmbedText(embed, dateLabel = null) {
  const parts = []
  const text = (value) => (dateLabel ? replaceAnnouncementDate(value, dateLabel) : value)
  if (embed.author?.name) {
    parts.push(`**${text(embed.author.name)}**`)
  }
  if (embed.title) {
    parts.push(`# ${text(embed.title)}`)
  }
  if (embed.description) {
    parts.push(text(embed.description))
  }
  for (const field of embed.fields ?? []) {
    const value =
      dateLabel && isAnnouncementDetailLine(field.name, 'DATE')
        ? formatDateForLine(field.value ?? '', dateLabel)
        : text(field.value)
    parts.push(`**${text(field.name)}**\n${value}`)
  }
  return parts.map((part) => part?.trim()).filter(Boolean).join('\n')
}

function normalizeMediaSignature(value, fallbackName = null) {
  if (!value) return fallbackName ? `attachment:${fallbackName.toLowerCase()}` : null
  try {
    const url = new URL(value)
    if (url.pathname.startsWith('/attachments/')) {
      const segments = url.pathname.split('/').filter(Boolean)
      const file = segments.at(-1)
      return file ? `attachment:${decodeURIComponent(file).toLowerCase()}` : url.pathname
    }
    return `${url.hostname}${url.pathname}`
  } catch {
    return String(value).split(/[?#]/, 1)[0]
  }
}

export function announcementMessageSignature(message, normalizeDate = false) {
  const comparable = readableMessageSource(message)
  const dateToken = normalizeDate ? '<DATE>' : null
  const linkedMedia = []
  const comparableContent = dateToken
    ? replaceAnnouncementDate(comparable.content ?? '', dateToken)
    : comparable.content ?? ''
  const flattenedEmbeds = (comparable.embeds ?? []).map((embed) =>
    plainEmbedText(embed, dateToken),
  )
  const content = [comparableContent, ...flattenedEmbeds]
    .filter(Boolean)
    .join('\n\n')
    .replace(DISCORD_ATTACHMENT_URL, (url) => {
      linkedMedia.push(url)
      return ''
    })
    .trim()
  return JSON.stringify({
    content,
    media: [
      ...new Set(
        [
          ...linkedMedia.map((url) => normalizeMediaSignature(url)),
          ...[...(comparable.attachments?.values?.() ?? [])].map((attachment) =>
            normalizeMediaSignature(attachment.url, attachment.name),
          ),
          ...(comparable.embeds ?? []).flatMap((embed) => [
            normalizeMediaSignature(embed.image?.url),
            normalizeMediaSignature(embed.thumbnail?.url),
            normalizeMediaSignature(embed.video?.url),
          ]),
        ].filter(Boolean),
      ),
    ].sort(),
  })
}

export function cloneAnnouncementPayload(
  message,
  allowMentions,
  dateLabel = null,
) {
  const source = readableMessageSource(message)
  const payload = {
    allowedMentions: allowMentions
      ? { parse: ['everyone', 'roles', 'users'], repliedUser: false }
      : { parse: [], repliedUser: false },
  }
  const primaryContent = dateLabel
    ? replaceAnnouncementDate(source.content ?? '', dateLabel)
    : source.content ?? ''
  const embedTexts = (source.embeds ?? [])
    .slice(0, 10)
    .map((embed) => plainEmbedText(embed, dateLabel))
  const contentParts = [primaryContent, ...embedTexts]
    .map((part) => part?.trim())
    .filter(Boolean)

  const attachments = [...(source.attachments?.values?.() ?? [])]
  if (contentParts.length === 0 && attachments.length === 0) {
    const embedMedia = [
      ...new Set(
        (source.embeds ?? [])
          .flatMap((embed) => [embed.image?.url, embed.video?.url, embed.url])
          .filter(Boolean),
      ),
    ]
    if (embedMedia.length > 0) contentParts.push(...embedMedia)
  }

  payload.content = contentParts.join('\n\n')
  if (payload.content.length > 2_000) {
    throw new Error(
      `Source message ${message.id} is longer than Discord's 2,000-character plain-message limit.`,
    )
  }
  if ((source.stickers?.size ?? 0) > 0) {
    payload.stickers = [...source.stickers.keys()].slice(0, 3)
  }
  if (!payload.content && !payload.stickers && attachments.length === 0) {
    throw new Error(
      `Source message ${message.id} has no content that can be reposted.`,
    )
  }
  return { payload, attachments }
}

async function publishMessage(
  client,
  channel,
  source,
  allowMentions,
  dateLabel = null,
  uploadAttachments = sendDiscordAttachments,
) {
  const { payload, attachments } = cloneAnnouncementPayload(
    source,
    allowMentions,
    dateLabel,
  )
  return attachments.length > 0
    ? uploadAttachments(source.client ?? client, channel, attachments, payload)
    : channel.send(payload)
}

async function textChannel(client, channelId) {
  const channel = await client.channels.fetch(channelId)
  if (!channel?.isTextBased() || !('messages' in channel)) {
    throw new Error(`Announcement channel ${channelId} is not a readable text channel.`)
  }
  return channel
}

async function recentScheduledBotMessages(
  channel,
  clientUserId,
  scheduler,
  runKey,
) {
  const fetched = await channel.messages.fetch({ limit: 100, cache: false })
  return [...fetched.values()].filter((message) => {
    if (message.author?.id !== clientUserId) return false
    const local = localDateTime(
      new Date(message.createdTimestamp),
      scheduler.timezone,
    )
    const scheduled = timeParts(scheduler.time)
    const scheduledMinutes =
      Number(scheduled.hour) * 60 + Number(scheduled.minute)
    return local.dateKey === runKey && local.minutes >= scheduledMinutes
  })
}

async function publishAfterMessageOnce(
  client,
  action,
  scheduler,
  runKey,
  { force = false, uploadAttachments = sendDiscordAttachments } = {},
) {
  const channel = await textChannel(client, action.channelId)
  const sourceChannel =
    action.sourceChannelId && action.sourceChannelId !== action.channelId
      ? await textChannel(client, action.sourceChannelId)
      : channel
  const source = await sourceChannel.messages.fetch(action.messageId)
  if (!force) {
    const recent = await recentScheduledBotMessages(
      channel,
      client.user.id,
      scheduler,
      runKey,
    )
    const signature = announcementMessageSignature(source)
    if (
      recent.some(
        (message) => announcementMessageSignature(message) === signature,
      )
    ) {
      return false
    }
  }
  const allowMentions =
    action.allowMentions === false
      ? false
      : announcementAllowsMentions(scheduler.allowMentions, force)
  await publishMessage(
    client,
    channel,
    source,
    allowMentions,
    null,
    uploadAttachments,
  )
  return true
}

export async function publishScrimAnnouncementGroup(
  client,
  group,
  scheduler,
  runKey,
  { force = false, log = true, uploadAttachments = sendDiscordAttachments } = {},
) {
  const channel = await textChannel(client, group.channelId)
  const sources = await Promise.all(
    group.messageIds.map((messageId) => channel.messages.fetch(messageId)),
  )
  const recent = force
    ? []
    : await recentScheduledBotMessages(
        channel,
        client.user.id,
        scheduler,
        runKey,
      )
  const remainingRecent = [...recent]
  const datedMessageIds = new Set(group.dateMessageIds ?? [])
  const dateLabel = announcementDateLabel(runKey)

  let posted = 0
  for (const source of sources) {
    const updatesDate = datedMessageIds.has(source.id)
    const signature = announcementMessageSignature(source, updatesDate)
    const existingIndex = remainingRecent.findIndex(
      (message) =>
        announcementMessageSignature(message, updatesDate) === signature,
    )
    if (existingIndex >= 0) {
      remainingRecent.splice(existingIndex, 1)
      continue
    }
    await publishMessage(
      client,
      channel,
      source,
      announcementAllowsMentions(scheduler.allowMentions, force),
      updatesDate ? dateLabel : null,
      uploadAttachments,
    )
    posted += 1
  }

  let afterPosted = 0
  for (const action of group.afterMessages ?? []) {
    if (
      await publishAfterMessageOnce(client, action, scheduler, runKey, {
        force,
        uploadAttachments,
      })
    ) {
      afterPosted += 1
    }
  }

  if (log) {
    console.log(
      `${group.label} weekly announcement ` +
        `${posted > 0 ? `posted (${posted} message(s))` : 'already posted'} ` +
        `with ${afterPosted > 0 ? `${afterPosted} follow-up` : 'follow-up already posted'} ` +
        `for ${runKey}.`,
    )
  }
  return { posted, afterPosted }
}

function canRunScrimAnnouncementTest(interaction, member, options = {}) {
  if (interaction.guild?.ownerId && interaction.user?.id === interaction.guild.ownerId) {
    return true
  }
  if (member?.permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
    return true
  }
  const openerIds = new Set([
    ...NIGHTRAID_ADMIN_DISCORD_IDS,
    ...splitIds(options.openerIds ?? process.env.SCRIM_REGISTRATION_OPENER_IDS),
    ...splitIds(options.administratorIds ?? process.env.ADMIN_DISCORD_IDS),
  ])
  if (openerIds.has(String(interaction.user?.id ?? ''))) return true

  return canAnnounce({
    interaction,
    member,
    administratorIds: openerIds,
    administratorRoleIds: new Set(splitIds(options.administratorRoleIds ?? process.env.ADMIN_ROLE_ID)),
    tournamentAdminRoleIds: new Set(
      splitIds(
        options.tournamentAdminRoleIds ??
          process.env.TOURNAMENT_ADMIN_ROLE_ID ??
          process.env.GAME_RESULTS_TOURNAMENT_ADMIN_ROLE_IDS,
      ),
    ),
    announcerRoleIds: new Set(splitIds(options.announcerRoleIds ?? process.env.ANNOUNCE_ROLE_IDS)),
  })
}

export function installScrimAnnouncementAutomation(
  client,
  options = {},
) {
  const config = options.config ?? loadScrimAnnouncementConfig(options.env ?? process.env)
  const uploadAttachments = options.uploadAttachments ?? sendDiscordAttachments
  const now = options.now ?? (() => new Date())
  const groups = config.groups.filter((group) => group.enabled)
  if (groups.length === 0) {
    console.log('Weekly scrim announcement automation is disabled.')
    return {
      config,
      tick: async () => undefined,
      handleInteraction: async () => ({ status: 'disabled' }),
    }
  }

  const activeRuns = new Set()
  const completedRuns = new Set()
  let testActive = false

  async function tick() {
    const runKey = scheduledRunKey(now(), config)
    if (!runKey) return

    for (const group of groups) {
      const groupRunKey = `${group.label}:${runKey}`
      if (activeRuns.has(groupRunKey) || completedRuns.has(groupRunKey)) continue
      activeRuns.add(groupRunKey)
      try {
        await publishScrimAnnouncementGroup(client, group, config, runKey, {
          uploadAttachments,
        })
        completedRuns.add(groupRunKey)
      } catch (reason) {
        options.errorReporter?.report?.('scrim_announcement_schedule', reason)
        console.error(
          `${group.label} weekly announcement failed:`,
          reason instanceof Error ? reason.message : reason,
        )
      } finally {
        activeRuns.delete(groupRunKey)
      }
    }
  }

  async function handleInteraction(interaction) {
    if (
      !interaction.isChatInputCommand?.() ||
      interaction.commandName !== TEST_COMMAND_NAME
    ) {
      return { status: 'ignored' }
    }

    if (!interaction.guildId) {
      await interaction.reply({
        content: '⚠️ `/test` only works inside the NIGHTRAID server.',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      return { status: 'rejected' }
    }

    const member =
      interaction.member?.permissions || interaction.member?.roles
        ? interaction.member
        : await interaction.guild?.members
            ?.fetch?.(interaction.user.id)
            .catch(() => interaction.member)
    if (!canRunScrimAnnouncementTest(interaction, member, options)) {
      await interaction.reply({
        content: '⚠️ Only an administrator, Tournament Admin, Announcer, or scrim opener may run `/test`.',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      return { status: 'unauthorized' }
    }

    if (testActive) {
      await interaction.reply({
        content: '⚠️ A scheduler test is already running. Please wait for it to finish.',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      return { status: 'busy' }
    }

    testActive = true
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      const inputDate = interaction.options?.getString?.('date')?.trim()
      let runKey
      if (inputDate) {
        if (!isValidRunKey(inputDate)) {
          await interaction.editReply({
            content: '❌ Invalid date format. Please use a valid YYYY-MM-DD date (e.g. 2026-08-03).',
            allowedMentions: { parse: [] },
          })
          return { status: 'invalid_date' }
        }
        runKey = inputDate
      } else {
        runKey = localDateTime(now(), config.timezone).dateKey
      }

      const results = []
      for (const group of groups) {
        try {
          const outcome = await publishScrimAnnouncementGroup(
            client,
            group,
            config,
            runKey,
            { force: true, log: false, uploadAttachments },
          )
          results.push(
            `✅ **${group.label}:** ${outcome.posted} announcement message(s) and ${outcome.afterPosted} starter GIF message(s) posted.`,
          )
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          console.error(`/${TEST_COMMAND_NAME} ${group.label} failed:`, message)
          results.push(`❌ **${group.label}:** ${message}`)
        }
      }

      await interaction.editReply({
        content: [
          `**Scheduler test for ${announcementDateLabel(runKey)}**`,
          ...results,
          '',
          `The automatic schedule remains ${config.weekday} at ${config.time} (${config.timezone}).`,
        ].join('\n'),
        allowedMentions: { parse: [] },
      })
      return { status: 'completed', runKey }
    } catch (reason) {
      options.errorReporter?.report?.('scrim_announcement_test', reason)
      const message = reason instanceof Error ? reason.message : String(reason)
      console.error(`/${TEST_COMMAND_NAME} failed:`, message)
      const payload = {
        content: `❌ Scheduler test failed: ${message}`,
        allowedMentions: { parse: [] },
      }
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(payload).catch(() => undefined)
      } else {
        await interaction
          .reply({ ...payload, flags: MessageFlags.Ephemeral })
          .catch(() => undefined)
      }
      return { status: 'failed' }
    } finally {
      testActive = false
    }
  }

  client.once(Events.ClientReady, () => {
    console.log(
      `Weekly scrim announcements scheduled for ${config.weekday} at ${config.time} (${config.timezone}).`,
    )
    void tick()
    const timer = setInterval(() => void tick(), 15_000)
    timer.unref?.()
  })

  client.on(Events.InteractionCreate, (interaction) => {
    handleInteraction(interaction).catch((reason) => {
      options.errorReporter?.report?.('scrim_announcement_test_unhandled', reason)
      console.error(`/${TEST_COMMAND_NAME} unhandled failure:`, reason instanceof Error ? reason.message : reason)
    })
  })

  return { config, tick, handleInteraction }
}
