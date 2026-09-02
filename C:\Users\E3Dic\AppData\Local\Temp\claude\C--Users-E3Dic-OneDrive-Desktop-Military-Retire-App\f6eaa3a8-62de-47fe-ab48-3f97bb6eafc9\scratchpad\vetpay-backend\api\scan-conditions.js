// Vercel serverless function. Receives one or more screenshots of a VA
// disability rating decision, sends them to Gemini for extraction, and
// returns a cleaned list of { name, percent } conditions.
//
// Required environment variables (set in Vercel project settings, never in
// code): GEMINI_API_KEY, APP_SHARED_SECRET.

export const config = {
  api: {
    bodyParser: { sizeLimit: "12mb" },
  },
};

const GEMINI_MODEL = "gemini-2.0-flash";

const PROMPT = `Extract every individual service-connected disability condition and its percentage rating from this VA disability rating decision document.

Return ONLY a JSON array like this, with no other text:
[{"name": "Tinnitus", "percent": 10}, {"name": "PTSD", "percent": 50}]

Rules:
- Only include individual rated conditions, not the combined/total rating line.
- "percent" must be a number (10, 20, 30, ... 100), not a string.
- If you can't confidently read a condition's name or percentage, omit that entry rather than guessing.
- If the image doesn't appear to be a VA rating document, return an empty array [].`;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (req.headers["x-app-secret"] !== process.env.APP_SHARED_SECRET) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { images } = req.body ?? {};
  if (!Array.isArray(images) || images.length === 0) {
    res.status(400).json({ error: "No images provided" });
    return;
  }
  if (images.length > 5) {
    res.status(400).json({ error: "Too many images (max 5)" });
    return;
  }

  const parts = [
    { text: PROMPT },
    ...images.map((img) => ({
      inline_data: { mime_type: img.mimeType || "image/jpeg", data: img.base64 },
    })),
  ];

  try {
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      }
    );

    if (!geminiRes.ok) {
      const detail = await geminiRes.text();
      res.status(502).json({ error: "AI service error", detail });
      return;
    }

    const data = await geminiRes.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      res.status(502).json({ error: "No response from AI service" });
      return;
    }

    let conditions;
    try {
      conditions = JSON.parse(text);
    } catch {
      res.status(502).json({ error: "Could not parse AI response" });
      return;
    }

    if (!Array.isArray(conditions)) {
      res.status(502).json({ error: "Unexpected response format" });
      return;
    }

    const cleaned = conditions
      .filter(
        (c) =>
          c &&
          typeof c.name === "string" &&
          c.name.trim().length > 0 &&
          typeof c.percent === "number"
      )
      .map((c) => ({
        name: c.name.trim(),
        percent: Math.min(100, Math.max(0, Math.round(c.percent))),
      }));

    res.status(200).json({ conditions: cleaned });
  } catch {
    res.status(500).json({ error: "Server error" });
  }
}
