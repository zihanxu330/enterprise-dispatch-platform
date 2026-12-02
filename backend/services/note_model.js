const ALLOWED = new Set(['daily', 'deep', 'appliance', 'moving', 'nanny', 'elderly']);

async function extractModelTags(note) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key || !String(note || '').trim() || typeof fetch !== 'function') return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        temperature: 0,
        max_tokens: 80,
        messages: [{
          role: 'user',
          content: `只输出JSON数组，元素只能是 daily、deep、appliance、moving、nanny、elderly。从备注提取额外技能，没有就输出 []。备注：${String(note).slice(0, 200)}`,
        }],
      }),
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content || '';
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return [];
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => ALLOWED.has(item));
  } catch (error) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { extractModelTags };
