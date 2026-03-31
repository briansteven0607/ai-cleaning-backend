require('dotenv').config()

const express = require('express')
const { createClient } = require('@supabase/supabase-js')

const app = express()
app.use(express.json({ limit: '10mb' }))

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY
)

const AIRTABLE_TOKEN = process.env.AIRTABLE_TOKEN
const AIRTABLE_BASE_ID = process.env.AIRTABLE_BASE_ID
const AIRTABLE_TABLE_NAME = process.env.AIRTABLE_TABLE_NAME || 'Leads'


function toTextOrNull(value) {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  if (!text) return null

  const low = text.toLowerCase()
  if (low === 'null' || low === 'undefined') return null

  return text
}

function toNumberOrNull(value) {
  if (value === undefined || value === null || value === '') return null

  const cleaned = String(value).replace(/[^0-9.]/g, '')
  if (!cleaned) return null

  const num = Number(cleaned)
  return Number.isFinite(num) ? num : null
}

function isValid(value) {
  if (value === undefined || value === null) return false
  const v = String(value).trim().toLowerCase()
  return v !== '' && v !== 'null' && v !== 'undefined'
}

function getTranscriptString(data) {
  return (
    data?.transcript ||
    data?.call?.transcript ||
    (data?.transcript_object ? JSON.stringify(data.transcript_object) : '') ||
    (data?.call?.transcript_object ? JSON.stringify(data.call.transcript_object) : '') ||
    ''
  )
}

function getNextFollowUpDate(leadType, nextCount) {
  const now = Date.now()

  if (leadType === 'Commercial') {
    if (nextCount === 1) return new Date(now + 4 * 60 * 60 * 1000).toISOString()
    if (nextCount === 2) return new Date(now + 24 * 60 * 60 * 1000).toISOString()
    if (nextCount === 3) return new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString()
    return null
  }

  if (nextCount === 1) return new Date(now + 6 * 60 * 60 * 1000).toISOString()
  if (nextCount === 2) return new Date(now + 24 * 60 * 60 * 1000).toISOString()

  return null
}

function normalizePhone(phone) {
  if (!phone) return null

  const raw = String(phone).trim()
  const digits = raw.replace(/\D/g, '')
  if (!digits) return null

  if (raw.startsWith('+') && digits.length >= 10) {
    return `+${digits}`
  }

  if (digits.length === 11 && digits.startsWith('1')) {
    return `+${digits}`
  }

  if (digits.length === 10) {
    return `+1${digits}`
  }

  return `+${digits}`
}

function extractField(text, field) {
  if (!text) return null

  const escapedPattern = new RegExp(`\\\\"${field}\\\\":\\\\s*\\\\"([^"]*)\\\\"`)
  const normalPattern = new RegExp(`"${field}"\\s*:\\s*"([^"]*)"`)
  const numberPattern = new RegExp(`"${field}"\\s*:\\s*([0-9.]+)`)

  const escapedMatch = text.match(escapedPattern)
  if (escapedMatch && escapedMatch[1] !== undefined) return escapedMatch[1]

  const normalMatch = text.match(normalPattern)
  if (normalMatch && normalMatch[1] !== undefined) return normalMatch[1]

  const numberMatch = text.match(numberPattern)
  if (numberMatch && numberMatch[1] !== undefined) return numberMatch[1]

  return null
}

function fallbackCadFromTranscript(text) {
  const cad = {
    customer_name: extractField(text, 'customer_name'),
    phone: extractField(text, 'phone'),
    address: extractField(text, 'address'),
    state: extractField(text, 'state'),
    service: extractField(text, 'service'),
    square_feet: extractField(text, 'square_feet'),
    ['square feet']: extractField(text, 'square feet'),
    bedrooms: extractField(text, 'bedrooms'),
    bathrooms: extractField(text, 'bathrooms'),
    frequency: extractField(text, 'frequency'),
    extras: extractField(text, 'extras'),
    price: extractField(text, 'price'),
    summary: extractField(text, 'summary'),
    source: extractField(text, 'source')
  }

  return Object.fromEntries(
    Object.entries(cad).filter(([, value]) => isValid(value))
  )
}

function getAnalysis(data) {
  return (
    data?.call_analysis ||
    data?.call?.call_analysis ||
    data?.call?.analysis ||
    {}
  )
}

function getCad(data, analysis, transcript) {
  let cad =
    analysis?.custom_analysis_data ||
    data?.custom_analysis_data ||
    {}

  if (!cad || Object.keys(cad).length === 0) {
    const fallback = fallbackCadFromTranscript(transcript)
    if (Object.keys(fallback).length > 0) {
      cad = fallback
      console.log('✅ FALLBACK FROM TRANSCRIPT WORKED:')
      console.log(JSON.stringify(cad, null, 2))
    }
  }

  return cad
}

app.get('/', (req, res) => {
  res.status(200).send('Server running ✅')
})

async function sendLeadToAirtable(lead) {
  if (!AIRTABLE_TOKEN || !AIRTABLE_BASE_ID || !AIRTABLE_TABLE_NAME) {
    console.log('⚠️ Airtable no configurado. Saltando envío.')
    return
  }

  console.log('AIRTABLE_TOKEN OK:', !!AIRTABLE_TOKEN)
  console.log('AIRTABLE_BASE_ID:', AIRTABLE_BASE_ID)
  console.log('AIRTABLE_TABLE_NAME:', AIRTABLE_TABLE_NAME)

  const fields = {
    follow_up_count: lead.follow_up_count ?? 0,
    last_contact: lead.last_contact || null,
    next_follow_up: lead.next_follow_up || null,
    replied_at: lead.replied_at || null,
    created_at: new Date().toISOString(),
    customer_name: lead.customer_name || '',
    phone: lead.phone || '',
    address: lead.address || '',
    state: lead.state || '',
    service_type: lead.service_type || '',
    lead_type: lead.lead_type || '',
    square_feet: lead.square_feet ?? null,
    bedrooms: lead.bedrooms ?? null,
    bathrooms: lead.bathrooms ?? null,
    frequency: lead.frequency || '',
    extras: lead.extras || '',
    price: lead.price ?? null,
    summary: lead.summary || '',
    call_successful: !!lead.call_successful,
    source: lead.source || 'phone_call',
    priority: lead.priority || 'MEDIUM',
    lead_status: lead.lead_status || 'New',
    follow_up_status: lead.follow_up_status || 'Pending'
  }

  const createUrl = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(AIRTABLE_TABLE_NAME)}`
  console.log('AIRTABLE URL:', createUrl)

  const response = await fetch(createUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${AIRTABLE_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      records: [{ fields }]
    })
  })

  const result = await response.json()

  if (!response.ok) {
    console.error('❌ Airtable insert error:', result)
    throw new Error(result?.error?.message || 'Airtable insert failed')
  }

  console.log('✅ Lead guardado en Airtable')
}

async function sendTelegramNotification(lead) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const chatId = process.env.TELEGRAM_CHAT_ID

  if (!token || !chatId) {
    console.log('⚠️ Telegram no configurado')
    return
  }

  const isInboundSms = String(lead.summary || '').startsWith('Inbound SMS received:')

  const title = isInboundSms
    ? '📩 INBOUND SMS - SSCLEANING'
    : '🚨 NEW LEAD - SSCLEANING'

  const message = `
${title}

👤 Name: ${lead.customer_name || 'N/A'}
📞 Phone: ${lead.phone || 'N/A'}
📍 Address: ${lead.address || 'N/A'}

🧹 Service: ${lead.service_type || 'N/A'}
📐 Sqft: ${lead.square_feet || 'N/A'}
📅 Frequency: ${lead.frequency || 'N/A'}

💰 Price: $${lead.price || '0'}
🔥 Priority: ${lead.priority || 'N/A'}

📝 Summary:
${lead.summary || 'N/A'}
  `

  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message
      })
    })

    console.log('✅ Telegram enviado')
  } catch (err) {
    console.error('❌ Error Telegram:', err)
  }
}

async function sendLeadSms(lead) {
  if (!process.env.TELNYX_API_KEY || !process.env.TELNYX_FROM_NUMBER) {
    console.log('⚠️ Telnyx SMS no configurado. Saltando SMS.')
    return
  }

  const to = normalizePhone(lead.phone)
  const from = normalizePhone(process.env.TELNYX_FROM_NUMBER) || String(process.env.TELNYX_FROM_NUMBER).trim()

  if (!to) {
    console.log('⚠️ Lead sin teléfono válido. No se envía SMS.')
    return
  }

  const customerName = lead.customer_name || 'Customer'
  const service = lead.service_type || 'Cleaning service'
  const address = lead.address || 'address pending'
  const state = lead.state ? `, ${lead.state}` : ''
  const price =
    typeof lead.price === 'number' && Number.isFinite(lead.price)
      ? `$${lead.price.toLocaleString()}`
      : null

  const summary = lead.summary || ''
  const wantsToMoveForward =
    /schedule|book|start|walkthrough|visit|confirmed|move forward|advance|interested/i.test(summary) ||
    lead.lead_status === 'Booked'

  let body =
    `Hi ${customerName}, thank you for contacting Smarter Solutions.\n\n` +
    `Here is a summary of your quote:\n` +
    `Service: ${service}\n` +
    `Address: ${address}${state}\n`

  if (price) {
    body += `Estimated price: ${price}\n`
  }

  if (summary) {
    body += `Summary: ${summary}\n`
  }

  body += '\n'

  if (wantsToMoveForward) {
    body += `One of our agents will contact you shortly to confirm the visit details.`
  } else {
    body += `Reply YES if you would like to move forward, or reply with any question.`
  }

  const response = await fetch('https://api.telnyx.com/v2/messages', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from,
      to,
      text: body
    })
  })

  const result = await response.json()

  if (!response.ok) {
    console.error('❌ Telnyx SMS error:', result)
    throw new Error(result?.errors?.[0]?.detail || 'Telnyx SMS failed')
  }

  console.log('✅ SMS request accepted by Telnyx')
  console.log('TELNYX RESPONSE:', JSON.stringify(result, null, 2))
}
async function sendSmsViaTelnyx(to, text) {
  const apiKey = process.env.TELNYX_API_KEY
  const fromRaw = process.env.TELNYX_FROM_NUMBER

  const from = normalizePhone(fromRaw) || String(fromRaw || '').trim()
  const cleanTo = normalizePhone(to)

  if (!apiKey || !from || !cleanTo || !text) {
    console.log('⚠️ Telnyx SMS no configurado correctamente')
    return false
  }

  try {
    const response = await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        from,
        to: cleanTo,
        text
      })
    })

    const result = await response.json()

    if (!response.ok) {
      console.error('❌ Telnyx error:', result)
      return false
    }

    console.log('✅ SMS enviado correctamente por Telnyx')
    return true
  } catch (err) {
    console.error('❌ Error enviando SMS:', err)
    return false
  }
}

function buildFollowUpMessage(lead) {
  const name = lead.customer_name || 'there'
  const address = lead.address || 'your location'

  if (lead.lead_type === 'Commercial') {
    if ((lead.follow_up_count || 0) === 0) {
      return `Hi ${name}, just following up on your commercial cleaning request for ${address}. 

We’d be happy to schedule a walkthrough and provide a detailed plan tailored to your facility.

Reply YES and we’ll take care of everything.`
    }

    if ((lead.follow_up_count || 0) === 1) {
      return `Hi ${name}, I wanted to check if you're still considering cleaning services for ${address}. 

We have availability this week and can customize a plan that fits your needs and budget.

Let me know if you'd like to move forward.`
    }

    if ((lead.follow_up_count || 0) === 2) {
      return `Hi ${name}, this is a final follow-up regarding your commercial cleaning request.

If you'd still like assistance, feel free to reply anytime — we’d be glad to help.`
    }

    return null
  }

  // Residential
  if ((lead.follow_up_count || 0) === 0) {
    return `Hi ${name}, just checking in about your cleaning request for ${address}. 

We can get you scheduled quickly and make the process very easy.

Reply YES and we’ll take care of the rest.`
  }

  if ((lead.follow_up_count || 0) === 1) {
    return `Hi ${name}, just following up one last time regarding your cleaning service request.

If you're still interested, we'd be happy to assist you. Just let me know 🙂`
  }

  return null
}

function buildInboundReply(lead, incomingText) {
  const text = String(incomingText || '').trim().toLowerCase()
  const name = lead?.customer_name || 'there'

  if (/^(yes|yeah|yep|si|sí|interested|book|schedule|ok|okay|sure)$/i.test(text)) {
    return `Hi ${name}, thank you for confirming. One of our team members will contact you shortly to finalize your cleaning appointment details.`
  }

  if (/^(stop|unsubscribe|cancel)$/i.test(text)) {
    return `Understood. We will not send additional follow-up messages.`
  }

  return `Hi ${name}, thanks for your message. One of our team members will review it and get back to you shortly.`
}

async function processDueFollowUps() {
  try {
    const now = new Date().toISOString()

    const { data: leads, error } = await supabase
      .from('leads')
      .select('*')
      .eq('follow_up_status', 'Pending')
      .lte('next_follow_up', now)

    if (error) {
      console.error('❌ Error buscando follow ups:', error)
      return
    }

    if (!leads || leads.length === 0) {
      return
    }

    for (const lead of leads) {
if (lead.follow_up_status !== 'Pending') continue
if (lead.lead_status === 'Responded') continue
if (lead.follow_up_status === 'Responded') continue
if (lead.follow_up_status === 'Opted Out') continue

      if (!lead.phone) {
        console.log('⚠️ Lead sin teléfono, se omite follow up')
        continue
      }

      const message = buildFollowUpMessage(lead)

      if (!message) {
        await supabase
          .from('leads')
          .update({
            follow_up_status: 'Completed'
          })
          .eq('id', lead.id)

        continue
      }

      const sent = await sendSmsViaTelnyx(lead.phone, message)

      if (!sent) continue

      const nextCount = (lead.follow_up_count || 0) + 1
      const nextFollowUp = getNextFollowUpDate(lead.lead_type, nextCount)

      await supabase
        .from('leads')
        .update({
          follow_up_count: nextCount,
          last_contact: new Date().toISOString(),
          next_follow_up: nextFollowUp,
          follow_up_status: nextFollowUp ? 'Pending' : 'Completed'
        })
        .eq('id', lead.id)

      console.log(`✅ Follow up enviado a ${lead.customer_name || lead.phone}`)
    }
  } catch (err) {
    console.error('❌ Error general en processDueFollowUps:', err)
  }
}

async function updateLeadInAirtableByPhone(phone, fieldsToUpdate) {
  if (!AIRTABLE_TOKEN || !AIRTABLE_BASE_ID || !AIRTABLE_TABLE_NAME || !phone) {
    console.log('⚠️ Airtable no configurado o phone vacío')
    return
  }

  try {
    const normalizedPhone = normalizePhone(phone)

    const searchUrl = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(AIRTABLE_TABLE_NAME)}?filterByFormula=${encodeURIComponent(`{phone}='${normalizedPhone}'`)}&sort[0][field]=created_at&sort[0][direction]=desc&maxRecords=1`

    const searchResponse = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${AIRTABLE_TOKEN}`
      }
    })

    const searchResult = await searchResponse.json()

    if (!searchResponse.ok) {
      console.error('❌ Error buscando lead en Airtable:', searchResult)
      return
    }

    const record = searchResult.records?.[0]

    if (!record) {
      console.log('⚠️ No se encontró record en Airtable para actualizar:', normalizedPhone)
      return
    }

    const updateUrl = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(AIRTABLE_TABLE_NAME)}/${record.id}`

    const updateResponse = await fetch(updateUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${AIRTABLE_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        fields: fieldsToUpdate
      })
    })

    const updateResult = await updateResponse.json()

    if (!updateResponse.ok) {
      console.error('❌ Error actualizando Airtable:', updateResult)
      return
    }

    console.log('✅ Airtable actualizado correctamente')
  } catch (err) {
    console.error('❌ Error general actualizando Airtable:', err)
  }
}

async function handleInboundSms(data) {
  try {
    const eventType = data?.data?.event_type || data?.event_type || data?.event || ''
    const payload = data?.data?.payload || data?.payload || data
    const direction = payload?.direction || data?.direction || ''

    const from = normalizePhone(
      payload?.from?.phone_number ||
      payload?.from ||
      data?.from ||
      data?.from_number
    )

    const text =
      payload?.text ||
      payload?.body ||
      data?.text ||
      data?.body ||
      ''

    const looksInbound =
      String(direction).toLowerCase() === 'inbound' ||
      /message\.received|inbound/i.test(eventType)

    if (!looksInbound || !from) {
      return false
    }

    const altFrom = from.replace(/^\+1/, '')
    const local10 = altFrom.length === 10 ? altFrom : null

    let leads = []
    let error = null

    const exactQuery = await supabase
      .from('leads')
      .select('*')
      .eq('phone', from)
      .order('created_at', { ascending: false })
      .limit(1)

    if (exactQuery.error) {
      error = exactQuery.error
    } else {
      leads = exactQuery.data || []
    }

    if ((!leads || leads.length === 0) && local10) {
      const fallbackQuery = await supabase
        .from('leads')
        .select('*')
        .ilike('phone', `%${local10}`)
        .order('created_at', { ascending: false })
        .limit(5)

      if (fallbackQuery.error) {
        error = fallbackQuery.error
      } else {
        leads = fallbackQuery.data || []
      }
    }

    if (error) {
      console.error('❌ Error buscando lead por teléfono:', error)
      return true
    }

    const matchedLead = (leads || []).find((lead) => {
      const leadPhone = normalizePhone(lead.phone)
      if (!leadPhone) return false

      if (leadPhone === from) return true
      if (leadPhone.replace(/^\+1/, '') === altFrom) return true
      if (local10 && leadPhone.endsWith(local10)) return true

      return false
    })

    if (!matchedLead) {
      console.log('⚠️ No se encontró lead para SMS entrante:', from)
      return true
    }

    const lead = matchedLead
    const lowerText = String(text).trim().toLowerCase()

    let newFollowStatus = 'Responded'
    let newLeadStatus = 'Contacted'

    if (/^(stop|unsubscribe|cancel)$/i.test(lowerText)) {
      newFollowStatus = 'Opted Out'
      newLeadStatus = lead.lead_status || 'Contacted'
    } else if (/^(yes|yeah|yep|si|sí|interested|book|schedule|ok|okay|sure)$/i.test(lowerText)) {
      newLeadStatus = 'Responded'
    }

    const { error: updateError } = await supabase
      .from('leads')
      .update({
        phone: from,
        follow_up_status: newFollowStatus,
        lead_status: newLeadStatus,
        replied_at: new Date().toISOString(),
        last_contact: new Date().toISOString(),
        next_follow_up: null
      })
      .eq('id', lead.id)

    if (updateError) {
      console.error('❌ Error actualizando lead respondido:', updateError)
    }

await updateLeadInAirtableByPhone(from, {
  phone: from,
  follow_up_status: newFollowStatus,
  lead_status: newLeadStatus,
  replied_at: new Date().toISOString(),
  last_contact: new Date().toISOString(),
  next_follow_up: null
})

    const replyText = buildInboundReply(lead, text)
    if (replyText && newFollowStatus !== 'Opted Out') {
      await sendSmsViaTelnyx(from, replyText)
    }

    await sendTelegramNotification({
      customer_name: lead.customer_name,
      phone: from,
      address: lead.address,
      service_type: lead.service_type,
      lead_type: lead.lead_type,
      priority: lead.priority,
      summary: `Inbound SMS received: "${text}"`,
      lead_status: newLeadStatus,
      follow_up_status: newFollowStatus
    })

    console.log('✅ SMS entrante procesado correctamente')
    return true
  } catch (err) {
    console.error('❌ Error en handleInboundSms:', err)
    return true
  }
}

app.post('/webhook', async (req, res) => {
  try {
    const data = req.body || {}

const handledInboundSms = await handleInboundSms(data)
if (handledInboundSms) {
  return res.status(200).send('OK')
}

    console.log('📞 NEW CALL DATA:')
    console.log(JSON.stringify(data, null, 2))

    const analysis = getAnalysis(data)
    const transcript = getTranscriptString(data)
    const cad = getCad(data, analysis, transcript)

    console.log('EVENT TYPE:', data?.event || null)
    console.log('CUSTOM ANALYSIS DATA FINAL:')
    console.log(JSON.stringify(cad, null, 2))

    const lead = {
      customer_name: toTextOrNull(cad.customer_name),
      phone: normalizePhone(
  toTextOrNull(cad.phone) ||
  toTextOrNull(data?.from_number) ||
  toTextOrNull(data?.call?.from_number)
),

      address: toTextOrNull(cad.address),
      state: toTextOrNull(cad.state),
      service_type: toTextOrNull(cad.service),

      square_feet:
        toNumberOrNull(cad['square feet']) ??
        toNumberOrNull(cad.square_feet),

      bedrooms: toNumberOrNull(cad.bedrooms),
      bathrooms: toNumberOrNull(cad.bathrooms),
      frequency: toTextOrNull(cad.frequency),
      extras: toTextOrNull(cad.extras),
      price: toNumberOrNull(cad.price),

      summary:
        toTextOrNull(cad.summary) ||
        toTextOrNull(analysis?.call_summary),

      transcript: toTextOrNull(transcript),

      call_successful:
        typeof analysis?.call_successful === 'boolean'
          ? analysis.call_successful
          : null,

      source:
        toTextOrNull(cad.source) ||
        toTextOrNull(data?.direction) ||
        toTextOrNull(data?.call?.direction) ||
        'retell',

      raw_payload: data
    }


if (
  lead.service_type &&
  /commercial|janitorial|office|restaurant|retail|bank|medical/i.test(lead.service_type)
) {
  lead.lead_type = 'Commercial'
} else {
  lead.lead_type = 'Residential'
}


// Estados iniciales
lead.lead_status = 'New'
lead.follow_up_status = 'Pending'
lead.follow_up_count = 0
lead.last_contact = new Date().toISOString()
lead.next_follow_up = getNextFollowUpDate(lead.lead_type, 1)

// Prioridad inteligente
if (
  lead.service_type === 'Regular commercial cleaning' ||
  lead.lead_type === 'Commercial' ||
  (typeof lead.price === 'number' && lead.price >= 1000)
) {
  lead.priority = 'HIGH'
} else if (lead.customer_name || lead.phone) {
  lead.priority = 'MEDIUM'
} else {
  lead.priority = 'LOW'
}

    console.log('✅ CLEAN LEAD FINAL:')
    console.log(JSON.stringify(lead, null, 2))

    const hasUsefulData = [
      lead.customer_name,
      lead.phone,
      lead.address,
      lead.summary
    ].some(isValid)

    console.log('DEBUG HAS USEFUL DATA:', hasUsefulData)
    console.log(
      'DEBUG LEAD VALUES:',
      lead.customer_name,
      lead.phone,
      lead.address,
      lead.summary
    )

    if (!hasUsefulData) {
      console.log('⚠️ No useful lead data found. Skipping insert.')
      return res.status(200).send('OK')
    }

    const { error } = await supabase
  .from('leads')
  .insert([lead])

if (error) {
  console.error('❌ Supabase insert error:', error)
  return res.status(500).send('Supabase insert failed')
}

await sendLeadToAirtable(lead)
await sendTelegramNotification(lead)
await sendLeadSms(lead)

console.log('✅ Lead guardado correctamente en Supabase')
return res.status(200).send('OK')
  } catch (err) {
    console.error('❌ Server error:', err)
    return res.status(500).send('Error')
  }
})

setInterval(() => {
  processDueFollowUps().catch(console.error)
}, 60 * 1000)

const PORT = process.env.PORT || 3000
app.listen(PORT, '0.0.0.0', () => {
  console.log('🔥 SERVER VERSION PRO LOADED')
  console.log(`🚀 Server running on port ${PORT}`)
})