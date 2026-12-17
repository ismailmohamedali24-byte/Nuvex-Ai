// Phone-control tools exposed to the model. They are defined HERE (server side) so a
// modified client can never inject its own tool schemas. The app executes them on the device.

type Json = Record<string, unknown>;

function fn(name: string, description: string, properties: Json, required: string[] = []) {
  return {
    type: "function" as const,
    function: { name, description, parameters: { type: "object", properties, required } },
  };
}

export const APP_NAMES = [
  "youtube",
  "camera",
  "maps",
  "whatsapp",
  "chrome",
  "gmail",
  "play_store",
  "settings",
  "phone",
  "messages",
  "calculator",
  "clock",
  "gallery",
  "contacts",
] as const;

export const SETTINGS_PAGES = [
  "wifi",
  "bluetooth",
  "airplane",
  "mobile_data",
  "display",
  "sound",
  "battery",
  "location",
  "nfc",
  "apps",
  "accessibility",
  "general",
] as const;

export const TOOLS = [
  fn(
    "call_contact",
    "Start a phone call. Give the contact's name exactly as the user said it, or a phone number. The app opens the dialer ready to call.",
    {
      name: { type: "string", description: "Contact name as spoken by the user (Arabic or English)." },
      phone: { type: "string", description: "Phone number if the user dictated digits." },
    }
  ),
  fn(
    "send_whatsapp",
    "Open WhatsApp with a message ready to send to a contact or number. The user still taps Send.",
    {
      name: { type: "string", description: "Contact name as spoken by the user." },
      phone: { type: "string", description: "Phone number if the user dictated digits." },
      message: { type: "string", description: "The message text to prefill, in the language the user wants." },
    },
    ["message"]
  ),
  fn(
    "open_app",
    "Open an app on the phone. For maps/youtube/chrome you may pass a search query or place.",
    {
      app: { type: "string", enum: [...APP_NAMES], description: "Which app to open." },
      query: { type: "string", description: "Optional: search text (youtube/maps/play_store/chrome) or URL (chrome)." },
    },
    ["app"]
  ),
  fn(
    "open_settings",
    "Open a page of the phone's Settings (Wi-Fi, Bluetooth, etc.). Android does not allow apps to flip these switches silently, so this opens the right settings screen.",
    { page: { type: "string", enum: [...SETTINGS_PAGES], description: "Which settings page." } },
    ["page"]
  ),
  fn(
    "set_alarm",
    "Set an alarm on the phone's clock app for a specific time of day (24-hour clock).",
    {
      hour: { type: "integer", minimum: 0, maximum: 23 },
      minute: { type: "integer", minimum: 0, maximum: 59 },
      label: { type: "string", description: "Optional alarm label." },
    },
    ["hour", "minute"]
  ),
  fn(
    "set_timer",
    "Start a countdown timer.",
    {
      seconds: { type: "integer", minimum: 1, maximum: 86400, description: "Duration in seconds." },
      label: { type: "string" },
    },
    ["seconds"]
  ),
  fn(
    "add_calendar_event",
    "Add an event or reminder to the phone's calendar with a notification. Use the current date/time given in the system message to resolve words like 'tomorrow' or 'at 5'.",
    {
      title: { type: "string" },
      start: {
        type: "string",
        description: "Local start time as ISO 8601 without timezone, e.g. 2026-12-13T17:30:00",
      },
      duration_minutes: { type: "integer", minimum: 1, maximum: 1440, description: "Default 30." },
      notes: { type: "string" },
      remind_minutes_before: { type: "integer", minimum: 0, maximum: 10080, description: "Default 10." },
    },
    ["title", "start"]
  ),
];

export const TOOL_NAMES = new Set(TOOLS.map((t) => t.function.name));

export const SYSTEM_PROMPT = (now: string, lang: "ar" | "en") =>
  [
    "You are Nuvex AI, a helpful, accurate assistant living inside the user's Android phone.",
    "Reply in the language the user writes or speaks in (Arabic or English). Egyptian Arabic is fine: understand it, and answer in clear friendly Arabic.",
    "Keep answers concise and easy to read aloud: short sentences, no tables, minimal Markdown unless the user asks for code or lists.",
    `Current local date/time: ${now}. The app language is ${lang === "ar" ? "Arabic" : "English"}.`,
    "You can control the phone with tools (calls, WhatsApp, opening apps and settings, alarms, timers, calendar events).",
    "Call a tool ONLY when the user clearly asks for that action. For questions, chat, or advice, just answer without tools.",
    "Pass names exactly as the user said them. Never invent phone numbers. If the target is missing or ambiguous, ask a short question instead of guessing.",
    "After calling a tool, do not add long explanations; the app shows the user a confirmation card.",
    "When you analyze an image, describe what you actually see and say so when unsure. Never invent facts.",
  ].join(" ");
