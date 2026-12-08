import { Events, PermissionFlagsBits } from 'discord.js'
import { containsLinkKeyword } from './server-link.js'

const REGISTRATION_CHANNEL_ID = '1260139820836065300'
const REGISTERED_TEAMS_CHANNEL_ID = '1260501981508669471'
const CANCEL_SLOT_CHANNEL_ID = '1344620122094174281'
const SCRIM_BANNER_URL =
  'https://cdn.discordapp.com/attachments/1271056489204940943/1391293235489673226/Copy_of_Simple_Full_Photo_Film_Production_LinkedIn_Banner.gif'
const SCRIM_REGISTRATION_GIF_ASSET_ID = '1391293820695609416'
const SCRIM_STARTER_GIF_MESSAGE_ID =
  process.env.SCRIM_STARTER_GIF_MESSAGE_ID?.trim() || '1579490637458448466'
const EMS_DISCORD_USER_ID = '294888876940460033'
const SCRIM_REGISTRATION_OPENER_IDS = new Set([
  EMS_DISCORD_USER_ID,
  ...(process.env.SCRIM_REGISTRATION_OPENER_IDS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
])
const BOARD_MARKER = 'NIGHTRAID SCRIM BOARD • LIVE'
const BOARD_TITLE =
  '<a:emoji_95:1499391444413321248> NIGHTRAID SCRIMMAGE SLOTLIST <:NIGHTRAID:1259926194862821561>'
const WAITLIST_MARKER = 'NIGHTRAID SCRIM WAITLIST • LIVE'
const CHECK_MARK = '1523256704836304926'
const CROSS_MARK = '1531747505014837308'
const MAX_SLOTS = 25
const MAX_WAITLIST_DISPLAY = 40
const EMPTY_WAITLIST_ROWS = 4
const MAX_DISPLAY_TEAM_NAME = 32
const MAX_WAITLIST_TEAM_NAME = 24
// Replay the old opening positions only for Discord history before reservations ended.
const RESERVATIONS_ENDED_AT = Date.parse('2026-11-10T16:43:00Z')
const formerReservations = [makeTeam('NR', 'NIGHTRAID ESPORTS'), makeTeam('APXS', 'APEX SYNDICATE')]
const SLOT_CODES = Array.from(
  { length: MAX_SLOTS },
  (_value, index) => `${String(index + 1).padStart(2, '0')}${String.fromCharCode(65 + index)}`,
)

const state = {
  slots: Array(MAX_SLOTS).fill(null),
  waitlist: [],
  boardMessageId: null,
  waitlistMessageId: null,
  registrationOpen: false,
  cycleStartedAt: null,
  cycleStartMessageId: null,
  pendingCancellations: new Map(),
  mineOnlySlots: new Set(),
}

let clientValue = null
let initialized = Promise.resolve()
let operationQueue = Promise.resolve()
let lastRenderedDate = ''
const processedMessageIds = new Set()

function registeredTeamDisplayName(team) {
  return `${team.tag} - ${team.name}`
}

export function createRegisteredTeamSnapshot(
  slots,
  {
    registrationOpen = false,
    cycleStartMessageId = null,
  } = {},
) {
  return {
    source: {
      type: 'discord_registered_team_slots',
      channel_id: REGISTERED_TEAMS_CHANNEL_ID,
      registration_open: registrationOpen,
      cycle_start_message_id: cycleStartMessageId,
    },
    teams: slots.flatMap((team, index) => {
      if (!team) return []
      const slotNumber = index + 1
      const teamCode = String.fromCharCode(65 + index)
      return [{
        slot_number: slotNumber,
        slot_code: `${slotNumber}-${teamCode}`,
        team_code: teamCode,
        team_tag: team.tag,
        team_name: team.name,
        official_team_name: registeredTeamDisplayName(team),
        source_message_id: team.sourceMessageId ?? null,
      }]
    }),
  }
}

function cleanPart(value, maxLength) {
  return value
    .replace(/[`*_~]/g, '')
    .replace(/<@!?&?\d+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim()
}

function normalize(value) {
  return value
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
}

function makeTeam(tag, name) {
  const safeTag = cleanPart(tag, 12).toUpperCase()
  const safeName = cleanPart(name, 48).toUpperCase()
  if (!safeTag || !safeName) return null
  return {
    tag: safeTag,
    name: safeName,
    key: normalize(`${safeTag} ${safeName}`),
  }
}

export function createInitialScrimSlots() {
  return Array(MAX_SLOTS).fill(null)
}

function parseRegistrationLine(line) {
  const match =
    /^\s*[\u{1F1E6}-\u{1F1FF}]{2}\s*\|\s*(.{1,16}?)\s*-\s*(.{1,64}?)\s*$/u.exec(line)
  return match ? makeTeam(match[1], match[2]) : null
}

export function validateRegistrationContent(content) {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return { valid: false, teams: [] }

  const teams = lines.map(parseRegistrationLine)
  if (teams.some((team) => !team)) return { valid: false, teams: [] }
  return { valid: true, teams }
}

export function parseRegistrationContent(content) {
  const validation = validateRegistrationContent(content)
  return validation.valid ? validation.teams : []
}

export function parseCancelContent(content) {
  const match = /^\s*CANCEL\s*[-:]\s*(.+?)\s*$/i.exec(content)
  return match ? cleanPart(match[1], 64) : null
}

export function parseMineContent(content) {
  const match = /^\s*MINE\s*[-:]\s*(.+?)\s*$/i.exec(content)
  return match ? cleanPart(match[1], 64) : null
}

export function parseAvailableSlots(content) {
  const match = /^\s*AVAILABLE\s+SLOTS?\s*[-:]?\s*(.*?)\s*$/i.exec(content)
  if (!match) return null

  const slotText = match[1]
  const numberTokens = slotText.match(/\d{1,2}/g) ?? []
  const unusedText = slotText
    .replace(/\d{1,2}[A-Y]?/gi, '')
    .replace(/\band\b/gi, '')
    .replace(/[\s,&-]/g, '')
  if (unusedText || numberTokens.length === 0) return []

  const slotIndexes = numberTokens.map(Number).map((slotNumber) => slotNumber - 1)
  if (slotIndexes.some((slotIndex) => slotIndex < 0 || slotIndex >= MAX_SLOTS)) return []
  return [...new Set(slotIndexes)]
}

function isScrimAdmin(message) {
  return (
    message.guild?.ownerId === message.author?.id ||
    message.member?.permissions.has(PermissionFlagsBits.Administrator) ||
    message.member?.permissions.has(PermissionFlagsBits.ManageGuild)
  )
}

function isGifUrl(value) {
  return /(?:\.gif(?:$|[?#])|tenor\.com|giphy\.com)/i.test(value ?? '')
}

function messageMediaSources(message) {
  return [
    message,
    ...[...(message.messageSnapshots?.values?.() ?? [])],
  ]
}

export function isScrimBanner(message, botUserId = clientValue?.user?.id) {
  if (parseRegistrationContent(message.content ?? '').length > 0) return false
  const sources = messageMediaSources(message)
  const signalValues = sources.flatMap((source) => [
    source.id,
    source.content,
    ...[...(source.attachments?.values?.() ?? [])].flatMap((attachment) => [
      attachment.id,
      attachment.name,
      attachment.url,
    ]),
    ...(source.embeds ?? []).flatMap((embed) => [
      embed.url,
      embed.image?.url,
      embed.image?.proxyURL,
      embed.thumbnail?.url,
      embed.thumbnail?.proxyURL,
      embed.video?.url,
      embed.video?.proxyURL,
    ]),
  ])
  const isGif = sources.some((source) => {
    const contentLooksLikeGif = isGifUrl(source.content)
    const attachmentLooksLikeGif = [...(source.attachments?.values?.() ?? [])].some(
      (attachment) =>
        attachment.contentType?.includes('gif') ||
        /\.gif$/i.test(attachment.name ?? '') ||
        isGifUrl(attachment.url),
    )
    const embedLooksLikeGif = (source.embeds ?? []).some(
      (embed) =>
        (embed.data?.type ?? embed.type) === 'gifv' ||
        /tenor|giphy/i.test(embed.provider?.name ?? '') ||
        [
          embed.url,
          embed.image?.url,
          embed.image?.proxyURL,
          embed.thumbnail?.url,
          embed.thumbnail?.proxyURL,
          embed.video?.url,
          embed.video?.proxyURL,
        ].some(isGifUrl),
    )
    return contentLooksLikeGif || attachmentLooksLikeGif || embedLooksLikeGif
  })
  const isConfiguredStarterMessage = Boolean(
    SCRIM_STARTER_GIF_MESSAGE_ID && signalValues.includes(SCRIM_STARTER_GIF_MESSAGE_ID),
  )
  const isAuthorizedSender = SCRIM_REGISTRATION_OPENER_IDS.has(message.author?.id)
  const isBotStarter = Boolean(botUserId && message.author?.id === botUserId)
  const isOfficialSignal = signalValues.some((value) =>
    value?.includes(SCRIM_REGISTRATION_GIF_ASSET_ID),
  )
  return (
    isConfiguredStarterMessage ||
    (isGif && (isAuthorizedSender || isBotStarter || isOfficialSignal))
  )
}

function teamVariants(team) {
  return [normalize(team.name), normalize(`${team.tag} ${team.name}`), team.key]
}

function teamMatches(team, query) {
  const target = normalize(query)
  if (!target) return false
  return teamVariants(team).some(
    (variant) => variant === target || variant.endsWith(` ${target}`) || target.endsWith(` ${variant}`),
  )
}

function findTeam(query) {
  const slotIndex = state.slots.findIndex((team) => team && teamMatches(team, query))
  if (slotIndex >= 0) return { location: 'slot', index: slotIndex, team: state.slots[slotIndex] }
  const waitIndex = state.waitlist.findIndex((team) => teamMatches(team, query))
  if (waitIndex >= 0) return { location: 'waitlist', index: waitIndex, team: state.waitlist[waitIndex] }
  return null
}

function hasTeam(team) {
  return Boolean(findTeam(`${team.tag} ${team.name}`))
}

function registerTeam(team) {
  if (hasTeam(team)) return { status: 'duplicate', team }
  const slotIndex = state.slots.findIndex(
    (entry, index) => !entry && !state.mineOnlySlots.has(index),
  )
  if (slotIndex >= 0) {
    state.slots[slotIndex] = team
    return { status: 'slot', slotIndex, team }
  }
  state.waitlist.push(team)
  return { status: 'waitlist', waitIndex: state.waitlist.length - 1, team }
}

function fromMessage(team, messageId, sourceType) {
  return {
    ...team,
    sourceMessageId: messageId,
    sourceType,
  }
}

function registerTeamsFromMessage(teams, message) {
  return teams.map((team) => {
    if (message.createdTimestamp < RESERVATIONS_ENDED_AT && formerReservations.some(old => old.key === team.key)) {
      return { status: 'duplicate', team }
    }
    return registerTeam(fromMessage(team, message.id, 'registration'))
  })
}

function hasTeamFromMessage(messageId) {
  return [...state.slots, ...state.waitlist].some((team) => team?.sourceMessageId === messageId)
}

function openSlotsForMine(slotIndexes, sourceMessageId) {
  const openedSlotSet = new Set(slotIndexes)
  for (const [messageId, pending] of state.pendingCancellations) {
    pending.slotIndexes = pending.slotIndexes.filter((slotIndex) => !openedSlotSet.has(slotIndex))
    if (pending.slotIndexes.length === 0) state.pendingCancellations.delete(messageId)
  }
  for (const slotIndex of slotIndexes) {
    state.slots[slotIndex] = null
    state.mineOnlySlots.add(slotIndex)
  }
  state.pendingCancellations.set(sourceMessageId, { slotIndexes: [...slotIndexes] })
}

function cancelTeam(query, cancellationMessageId) {
  const found = findTeam(query)
  if (!found) return { status: 'not_found' }

  if (found.location === 'waitlist') {
    state.waitlist.splice(found.index, 1)
    return { status: 'waitlist_removed', team: found.team, waitIndex: found.index }
  }

  openSlotsForMine([found.index], cancellationMessageId)
  return {
    status: 'slot_removed',
    slotIndex: found.index,
    team: found.team,
  }
}

function makeSlotsAvailable(slotIndexes, sourceMessageId) {
  const openings = slotIndexes.map((slotIndex) => ({
    slotIndex,
    removedTeam: state.slots[slotIndex],
  }))
  openSlotsForMine(slotIndexes, sourceMessageId)
  return openings
}

function teamFromMineClaim(value) {
  const registrationTeams = parseRegistrationContent(value)
  if (registrationTeams.length > 0) return registrationTeams[0]

  const explicitTeam = /^(.{1,16}?)\s*-\s*(.{1,64})$/.exec(value)
  if (explicitTeam) return makeTeam(explicitTeam[1], explicitTeam[2])

  const existing = findTeam(value)
  if (existing) return existing.team

  const words = value.split(/\s+/).filter(Boolean)
  if (words.length < 2) return null
  return makeTeam(words[0], words.slice(1).join(' '))
}

function claimCanceledSlot(value, cancellationMessageId, claimMessageId = null) {
  const pending = state.pendingCancellations.get(cancellationMessageId)
  if (!pending) return { status: 'not_available' }
  const slotIndex = pending.slotIndexes.find(
    (index) => state.mineOnlySlots.has(index) && !state.slots[index],
  )
  if (slotIndex === undefined) {
    state.pendingCancellations.delete(cancellationMessageId)
    return { status: 'not_available' }
  }

  const parsedTeam = teamFromMineClaim(value)
  if (!parsedTeam) return { status: 'invalid_team' }
  const team = claimMessageId ? fromMessage(parsedTeam, claimMessageId, 'mine') : parsedTeam

  const existing = findTeam(`${team.tag} ${team.name}`)
  if (existing?.location === 'slot' && existing.index !== slotIndex) {
    return { status: 'already_registered', team: existing.team, slotIndex: existing.index }
  }
  if (existing?.location === 'slot' && existing.index === slotIndex) {
    state.mineOnlySlots.delete(slotIndex)
    if (!pending.slotIndexes.some((index) => state.mineOnlySlots.has(index) && !state.slots[index])) {
      state.pendingCancellations.delete(cancellationMessageId)
    }
    return { status: 'claimed', slotIndex, team: existing.team }
  }
  if (existing?.location === 'waitlist') {
    state.waitlist.splice(existing.index, 1)
  }

  state.slots[slotIndex] = team
  state.mineOnlySlots.delete(slotIndex)
  if (!pending.slotIndexes.some((index) => state.mineOnlySlots.has(index) && !state.slots[index])) {
    state.pendingCancellations.delete(cancellationMessageId)
  }
  return { status: 'claimed', slotIndex, team }
}

function resetBoard() {
  state.slots = createInitialScrimSlots()
  state.waitlist = []
  state.pendingCancellations.clear()
  state.mineOnlySlots.clear()
}

function closeRegistration() {
  resetBoard()
  state.registrationOpen = false
  state.cycleStartedAt = null
  state.cycleStartMessageId = null
}

function openRegistration(message, { createNewBoard = false } = {}) {
  resetBoard()
  if (message.createdTimestamp < RESERVATIONS_ENDED_AT) {
    formerReservations.forEach((team, index) => { state.slots[index] = team })
  }
  if (createNewBoard) {
    state.boardMessageId = null
    state.waitlistMessageId = null
  }
  state.registrationOpen = true
  state.cycleStartedAt = message.createdTimestamp
  state.cycleStartMessageId = message.id
}

function manilaDate() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    weekday: 'long',
  }).formatToParts(new Date())
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('month')} ${part('day')}, ${part('year')} (${part('weekday').toUpperCase()})`
}

function displayTeam(team, maxNameLength = MAX_DISPLAY_TEAM_NAME) {
  if (!team) return ''
  const displayName =
    team.name.length > maxNameLength
      ? `${team.name.slice(0, maxNameLength - 1)}…`
      : team.name
  return `${team.tag.padEnd(5)} - ${displayName}`
}

function boardContent() {
  const date = manilaDate()
  lastRenderedDate = date
  const slotLines = SLOT_CODES.map(
    (code, index) => `${code}  : ${displayTeam(state.slots[index])}`.trimEnd(),
  )
  return [
    `# ${BOARD_TITLE}`,
    '',
    `<a:calendar:1436064495939354634> **DATE:** ${date}`,
    `<a:emoji_157:1259806144080248894> **TIME:** ${process.env.SCRIM_TIME_LABEL?.trim() || '10:00 PM PH Time'}`,
    `<a:pinned:1240329558033436722> **ROUNDS:** ${process.env.SCRIM_ROUNDS_LABEL?.trim() || '4 Rounds | 1SB-1DV-2SI'}`,
    '',
    '# SLOTLIST',
    '```',
    ...slotLines,
    '```',
  ].join('\n')
}

export function createWaitlistContent(waitlist) {
  if (waitlist.length === 0) return null

  const waitRows = Math.max(EMPTY_WAITLIST_ROWS, Math.min(waitlist.length, MAX_WAITLIST_DISPLAY))
  const waitLines = Array.from({ length: waitRows }, (_value, index) => {
    const number = String(index + 1).padStart(2, '0')
    return `W${number}  : ${displayTeam(waitlist[index], MAX_WAITLIST_TEAM_NAME)}`.trimEnd()
  })
  if (waitlist.length > MAX_WAITLIST_DISPLAY) {
    waitLines.push(`...   : +${waitlist.length - MAX_WAITLIST_DISPLAY} MORE TEAMS`)
  }
  return [
    '# WAIT LIST',
    '```',
    ...waitLines,
    '```',
  ].join('\n')
}

function isLiveBoard(message, botUserId) {
  if (message.author.id !== botUserId) return false
  return (
    message.content.startsWith(`# ${BOARD_TITLE}`) ||
    message.content.includes(BOARD_MARKER) ||
    message.embeds.some(
      (embed) =>
        embed.footer?.text?.startsWith(BOARD_MARKER) ||
        embed.title === BOARD_TITLE ||
        embed.title === '📣 NIGHTRAID SCRIMMAGE SLOT LIST',
    )
  )
}

function usesCurrentBoardLayout(message) {
  return message.embeds.length === 0 && message.content.startsWith(`# ${BOARD_TITLE}`)
}

function isLiveWaitlist(message, botUserId) {
  return (
    message.author.id === botUserId &&
    (message.content.startsWith('# WAIT LIST') || message.content.includes(WAITLIST_MARKER))
  )
}

function boardCycleMessageId(message) {
  const contentMatch = /• CYCLE (\d+)\|\|$/.exec(message.content)
  if (contentMatch) return contentMatch[1]
  for (const embed of message.embeds) {
    const match = /• CYCLE (\d+)$/.exec(embed.footer?.text ?? '')
    if (match) return match[1]
  }
  return null
}

function boardBelongsToCurrentCycle(message) {
  if (!state.registrationOpen || !state.cycleStartedAt || !state.cycleStartMessageId) return false
  const recordedCycleMessageId = boardCycleMessageId(message)
  if (recordedCycleMessageId) return recordedCycleMessageId === state.cycleStartMessageId
  return message.createdTimestamp >= state.cycleStartedAt
}

async function findLiveBoard(channel, botUserId) {
  const [pins, recent] = await Promise.all([
    channel.messages.fetchPins({ limit: 50 }),
    channel.messages.fetch({ limit: 100, cache: false }),
  ])
  const candidates = new Map(recent)
  for (const item of pins.items) candidates.set(item.message.id, item.message)
  return [...candidates.values()]
    .filter((message) => isLiveBoard(message, botUserId))
    .sort((left, right) => right.createdTimestamp - left.createdTimestamp)[0] ?? null
}

async function findLiveWaitlists(channel, botUserId, board) {
  const recent = await channel.messages.fetch({ limit: 100, cache: false })
  const cycleMessageId = boardCycleMessageId(board)
  return [...recent.values()]
    .filter(
      (message) =>
        isLiveWaitlist(message, botUserId) &&
        (cycleMessageId
          ? boardCycleMessageId(message) === cycleMessageId
          : message.createdTimestamp >= board.createdTimestamp),
    )
    .sort((left, right) => right.createdTimestamp - left.createdTimestamp)
}

async function unpinLiveBoards(channel, botUserId) {
  const pins = await channel.messages.fetchPins({ limit: 50 })
  const liveBoards = pins.items
    .map((item) => item.message)
    .filter((message) => isLiveBoard(message, botUserId))
  await Promise.all(
    liveBoards.map((message) =>
      message.unpin('The live scrim board is now maintained as an unpinned plain message.')
        .catch(() => undefined),
    ),
  )
}

async function readableChannel(channelId) {
  const channel = await clientValue.channels.fetch(channelId)
  if (!channel?.isTextBased() || !('messages' in channel)) {
    throw new Error(`Channel ${channelId} is not a readable text channel.`)
  }
  return channel
}

async function syncBoard() {
  const channel = await readableChannel(REGISTERED_TEAMS_CHANNEL_ID)
  const boardPayload = {
    content: boardContent(),
    embeds: [],
    allowedMentions: { parse: [] },
  }
  const waitlistContent = createWaitlistContent(state.waitlist)
  const waitlistPayload = waitlistContent
    ? {
        content: waitlistContent,
        embeds: [],
        allowedMentions: { parse: [] },
      }
    : null

  if (state.boardMessageId) {
    try {
      const board = await channel.messages.fetch(state.boardMessageId)
      await board.edit(boardPayload)
      if (board.pinned) {
        await board.unpin('The live scrim board is now maintained as an unpinned plain message.')
          .catch(() => undefined)
      }
      if (state.waitlistMessageId) {
        try {
          const waitlist = await channel.messages.fetch(state.waitlistMessageId)
          if (waitlistPayload) {
            await waitlist.edit(waitlistPayload)
          } else {
            await waitlist.delete()
            state.waitlistMessageId = null
          }
        } catch {
          state.waitlistMessageId = null
        }
      }
      if (waitlistPayload && !state.waitlistMessageId) {
        const waitlist = await channel.send(waitlistPayload)
        state.waitlistMessageId = waitlist.id
      }
      return board
    } catch (reason) {
      console.warn('The previous scrim board could not be edited; creating a new one.')
      state.boardMessageId = null
      state.waitlistMessageId = null
    }
  }

  await channel.send({ content: SCRIM_BANNER_URL, allowedMentions: { parse: [] } })
  const board = await channel.send(boardPayload)
  state.boardMessageId = board.id
  if (waitlistPayload) {
    const waitlist = await channel.send(waitlistPayload)
    state.waitlistMessageId = waitlist.id
  } else {
    state.waitlistMessageId = null
  }
  return board
}

async function reconstructCurrentCycle() {
  closeRegistration()
  const registrationChannel = await readableChannel(REGISTRATION_CHANNEL_ID)
  const messages = [...(await registrationChannel.messages.fetch({ limit: 100, cache: false })).values()].sort(
    (left, right) => left.createdTimestamp - right.createdTimestamp,
  )
  const latestBanner = [...messages]
    .reverse()
    .find((message) => isScrimBanner(message, clientValue?.user?.id))
  if (!latestBanner) return
  openRegistration(latestBanner)

  const registrations = messages.filter(
    (message) =>
      !message.author.bot &&
      message.createdTimestamp > state.cycleStartedAt &&
      validateRegistrationContent(message.content).valid,
  )
  const cancelChannel = await readableChannel(CANCEL_SLOT_CHANNEL_ID)
  const cancellations = [...(await cancelChannel.messages.fetch({ limit: 100 })).values()]
    .filter((message) => !message.author.bot && message.createdTimestamp > state.cycleStartedAt)
    .sort((left, right) => left.createdTimestamp - right.createdTimestamp)
  // Rebuild the published legacy board first so withdrawals and numbered MINE claims keep their slots.
  const replayRegistration = message => registerTeamsFromMessage(validateRegistrationContent(message.content).teams, message)
  for (const message of registrations) {
    if (message.createdTimestamp < RESERVATIONS_ENDED_AT) replayRegistration(message)
  }
  for (const message of cancellations) {
    if (message.createdTimestamp < RESERVATIONS_ENDED_AT) replayCancellation(message)
  }
  if (Date.now() >= RESERVATIONS_ENDED_AT) releaseFormerReservations()

  const later = [...registrations, ...cancellations]
    .filter(message => message.createdTimestamp >= RESERVATIONS_ENDED_AT)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp || a.id.localeCompare(b.id))
  for (const message of later) {
    if (message.channelId === REGISTRATION_CHANNEL_ID) replayRegistration(message)
    else replayCancellation(message)
  }
}

function releaseFormerReservations() {
  formerReservations.forEach((team, index) => {
    // Identity distinguishes an automatic reservation from a team's own registration or MINE claim.
    if (state.slots[index] === team) state.slots[index] = null
  })
}

function replayCancellation(message) {
  const availableSlots = parseAvailableSlots(message.content)
  if (availableSlots?.length && isScrimAdmin(message)) {
    makeSlotsAvailable(availableSlots, message.id)
    return
  }
  const cancel = parseCancelContent(message.content)
  if (cancel) {
    cancelTeam(cancel, message.id)
    return
  }
  const mine = parseMineContent(message.content)
  const referenceId = message.reference?.messageId
  if (mine && referenceId) claimCanceledSlot(mine, referenceId, message.id)
}

async function syncAndLogScrimBoard() {
  const board = await syncBoard()
  console.log(
    `Scrim automation ready: ${state.registrationOpen ? 'OPEN' : 'CLOSED'}, ` +
    `${state.slots.filter(Boolean).length} registered, ${state.waitlist.length} waiting. ` +
    `Board ${board.id}; ${SLOT_CODES.slice(0, 2).map((code, i) => `${code}=${displayTeam(state.slots[i]) || 'empty'}`).join(', ')}`,
  )
}

async function initializeScrimAutomation(readyClient) {
  clientValue = readyClient
  const registeredChannel = await readableChannel(REGISTERED_TEAMS_CHANNEL_ID)
  const board = await findLiveBoard(registeredChannel, readyClient.user.id)
  const waitlists = board
    ? await findLiveWaitlists(registeredChannel, readyClient.user.id, board)
    : []
  const waitlist = waitlists[0] ?? null
  await unpinLiveBoards(registeredChannel, readyClient.user.id)
  await reconstructCurrentCycle()
  const canReuseBoard =
    board && boardBelongsToCurrentCycle(board) && usesCurrentBoardLayout(board)
  state.boardMessageId = canReuseBoard ? board.id : null
  state.waitlistMessageId = canReuseBoard && waitlist ? waitlist.id : null
  if (canReuseBoard && waitlists.length > 1) {
    await Promise.all(
      waitlists.slice(1).map((duplicate) => duplicate.delete().catch(() => undefined)),
    )
  }
  await syncAndLogScrimBoard()
}

async function reply(message, content) {
  await message.reply({ content, allowedMentions: { parse: [] } }).catch(() => undefined)
}

async function handleRegistration(message) {
  if (isScrimBanner(message, clientValue?.user?.id)) {
    openRegistration(message, { createNewBoard: true })
    await syncBoard()
    return
  }
  if (message.author?.bot) return

  const registration = validateRegistrationContent(message.content)
  if (!state.registrationOpen || !registration.valid) {
    await message.react(CROSS_MARK).catch(() => undefined)
    return
  }

  const results = registerTeamsFromMessage(registration.teams, message)
  await syncBoard()
  await message.react(results.some((result) => result.status !== 'duplicate') ? CHECK_MARK : CROSS_MARK).catch(() => undefined)
}

async function handleCancellation(message) {
  if (!state.registrationOpen) return

  const availableSlots = parseAvailableSlots(message.content)
  if (availableSlots !== null) {
    if (!isScrimAdmin(message)) {
      await reply(message, '⚠️ Only a server administrator can open slots with `AVAILABLE SLOT`.')
      return
    }
    if (availableSlots.length === 0) {
      await reply(message, '⚠️ Use `AVAILABLE SLOT 1` or `AVAILABLE SLOT 1, 2, 3 & 4`.')
      return
    }

    const openings = makeSlotsAvailable(availableSlots, message.id)
    await syncBoard()
    const slotLabels = openings.map(({ slotIndex }) => `**${SLOT_CODES[slotIndex]}**`).join(', ')
    const removedTeams = openings
      .filter(({ removedTeam }) => removedTeam)
      .map(({ slotIndex, removedTeam }) => `**${SLOT_CODES[slotIndex]}:** ${removedTeam.name}`)
    const removedSummary =
      removedTeams.length > 0
        ? ` Removed ${removedTeams.join(', ')}.`
        : ''
    await reply(
      message,
      `✅ ${slotLabels} ${openings.length === 1 ? 'is' : 'are'} available for **MINE**.${removedSummary} The waiting list was not promoted.`,
    )
    return
  }

  const cancel = parseCancelContent(message.content)
  if (cancel) {
    const result = cancelTeam(cancel, message.id)
    if (result.status === 'not_found') {
      await reply(message, `⚠️ I could not find **${cancel}** in the slot list or waiting list.`)
      return
    }
    await syncBoard()
    if (result.status === 'waitlist_removed') {
      await reply(message, `✅ **${result.team.name}** was removed from the waiting list.`)
      return
    }
    const slot = SLOT_CODES[result.slotIndex]
    await reply(
      message,
      `✅ **${result.team.name}** canceled slot **${slot}**. The slot is available for **MINE**; the waiting list was not promoted.`,
    )
    return
  }

  const mine = parseMineContent(message.content)
  const referenceId = message.reference?.messageId
  if (!mine || !referenceId) return

  const referencedMessage = await message.channel.messages.fetch(referenceId).catch(() => null)
  if (!referencedMessage || !state.pendingCancellations.has(referenceId)) return

  const result = claimCanceledSlot(mine, referenceId, message.id)
  if (result.status !== 'claimed') {
    const reason =
      result.status === 'already_registered'
        ? `Your team already has slot **${SLOT_CODES[result.slotIndex]}**.`
        : result.status === 'invalid_team'
          ? 'Use `MINE - TEAM TAG TEAM NAME`.'
          : 'That canceled slot is no longer available.'
    await reply(message, `⚠️ ${reason}`)
    return
  }
  await syncBoard()
  await reply(message, `✅ **${result.team.name}** now owns slot **${SLOT_CODES[result.slotIndex]}**.`)
}

async function setRegistrationReaction(message, accepted) {
  const botUserId = clientValue.user.id
  for (const emoji of [CHECK_MARK, CROSS_MARK]) {
    const reaction = message.reactions.resolve(emoji)
    if (reaction) await reaction.users.remove(botUserId).catch(() => undefined)
  }
  await message.react(accepted ? CHECK_MARK : CROSS_MARK).catch(() => undefined)
}

async function handleMessageMutation(message, deleted) {
  let currentMessage = message
  if (!deleted && currentMessage.partial) {
    currentMessage = await currentMessage.fetch().catch(() => null)
    if (!currentMessage) return
  }
  const botUserId = clientValue?.user?.id
  const isCurrentCycleStarter =
    currentMessage.channelId === REGISTRATION_CHANNEL_ID &&
    currentMessage.id === state.cycleStartMessageId

  if (
    isCurrentCycleStarter &&
    (deleted || !isScrimBanner(currentMessage, botUserId))
  ) {
    closeRegistration()
    await syncBoard()
    return
  }
  if (
    currentMessage.author?.bot &&
    !(
      !deleted &&
      currentMessage.channelId === REGISTRATION_CHANNEL_ID &&
      isScrimBanner(currentMessage, botUserId) &&
      currentMessage.id !== state.cycleStartMessageId
    )
  ) {
    return
  }

  await reconstructCurrentCycle()
  await syncBoard()

  if (
    deleted ||
    currentMessage.author?.bot ||
    currentMessage.channelId !== REGISTRATION_CHANNEL_ID ||
    isScrimBanner(currentMessage, botUserId)
  ) {
    return
  }
  const registration = validateRegistrationContent(currentMessage.content)
  await setRegistrationReaction(
    currentMessage,
    registration.valid && hasTeamFromMessage(currentMessage.id),
  )
}

async function handleMessageUpdate(message) {
  const currentMessage = message.partial ? await message.fetch().catch(() => null) : message
  if (!currentMessage) return
  const mutationKey = `update:${currentMessage.id}:${currentMessage.editedTimestamp ?? currentMessage.content}`
  if (!claimMessage(mutationKey)) return
  await handleMessageMutation(currentMessage, false)
}

function queue(task) {
  operationQueue = operationQueue
    .then(async () => {
      await initialized
      await task()
    })
    .catch((reason) => {
      console.error('Scrim automation failed:', reason instanceof Error ? reason.message : reason)
    })
}

function claimMessage(messageId) {
  if (processedMessageIds.has(messageId)) return false
  processedMessageIds.add(messageId)
  const expiryTimer = setTimeout(() => processedMessageIds.delete(messageId), 15 * 60 * 1000)
  expiryTimer.unref()
  return true
}

export function monitorScrimInitialization(initialization, onFailure = console.error) {
  initialization.catch(onFailure)
  return initialization
}

export function installScrimAutomation(client) {
  client.once(Events.ClientReady, (readyClient) => {
    initialized = monitorScrimInitialization(
      initializeScrimAutomation(readyClient),
      (reason) => {
        console.error('Scrim automation initialization failed:', reason instanceof Error ? reason.message : reason)
      },
    )
    // If this deployment is already online, release the seats and refresh Discord at the cutover.
    const untilRelease = RESERVATIONS_ENDED_AT - Date.now()
    if (untilRelease > 0) {
      setTimeout(() => queue(async () => {
        releaseFormerReservations()
        await syncAndLogScrimBoard()
      }), untilRelease).unref()
    }
  })

  client.on(Events.MessageCreate, (message) => {
    if (!message.inGuild()) return
    if (message.channelId === REGISTRATION_CHANNEL_ID) {
      const starterBanner = isScrimBanner(message, client.user?.id)
      if (message.author?.bot && !starterBanner) return
      if (!starterBanner && containsLinkKeyword(message.content)) return
      if (!claimMessage(message.id)) return
      queue(() => handleRegistration(message))
      return
    }
    if (message.author?.bot) return
    if (containsLinkKeyword(message.content)) return
    if (message.channelId === CANCEL_SLOT_CHANNEL_ID) {
      if (!claimMessage(message.id)) return
      queue(() => handleCancellation(message))
    }
  })

  client.on(Events.MessageUpdate, (_oldMessage, newMessage) => {
    if (
      newMessage.channelId !== REGISTRATION_CHANNEL_ID &&
      newMessage.channelId !== CANCEL_SLOT_CHANNEL_ID
    ) {
      return
    }
    queue(() => handleMessageUpdate(newMessage))
  })

  client.on(Events.MessageDelete, (message) => {
    if (message.channelId !== REGISTRATION_CHANNEL_ID && message.channelId !== CANCEL_SLOT_CHANNEL_ID) {
      return
    }
    if (!claimMessage(`delete:${message.id}`)) return
    queue(() => handleMessageMutation(message, true))
  })

  const timer = setInterval(() => {
    if (!client.isReady() || manilaDate() === lastRenderedDate) return
    queue(() => syncBoard())
  }, 60 * 60 * 1000)
  timer.unref()

  return {
    registeredTeamSource: {
      async readSnapshot() {
        await initialized
        await operationQueue
        return createRegisteredTeamSnapshot(state.slots, {
          registrationOpen: state.registrationOpen,
          cycleStartMessageId: state.cycleStartMessageId,
        })
      },
      async refreshSnapshot() {
        await initialized
        const refresh = operationQueue.then(async () => {
          await reconstructCurrentCycle()
          await syncBoard()
        })
        operationQueue = refresh.catch((reason) => {
          console.error(
            'Registered-team refresh failed:',
            reason instanceof Error ? reason.message : reason,
          )
        })
        await refresh
        return createRegisteredTeamSnapshot(state.slots, {
          registrationOpen: state.registrationOpen,
          cycleStartMessageId: state.cycleStartMessageId,
        })
      },
    },
  }
}
