export const petMotionKinds = ['greet', 'happy', 'comfort', 'curious', 'surprised', 'sorry', 'thinking', 'farewell', 'shy', 'no', 'explain', 'talk', 'confused', 'serious', 'encourage', 'proud', 'playful', 'listen'] as const;
export type PetMotion = typeof petMotionKinds[number];

export function splitAssistantSentences(content: string): string[] {
  return (content.match(/[^。！？!?；;\n\r]+[。！？!?；;]?/gu) ?? [])
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function classifyPetMotion(sentence: string): PetMotion {
  const text = sentence.toLowerCase();
  if (/你好|您好|嗨|哈喽|早上好|晚上好|见到你|hello|hi\b|hey\b/.test(text)) return 'greet';
  if (/再见|回头见|拜拜|晚安|下次见|goodbye|bye\b|see you/.test(text)) return 'farewell';
  if (/抱歉|对不起|不好意思|是我疏忽|我错了|sorry|my mistake/.test(text)) return 'sorry';
  if (/怎么回事|不太明白|有点困惑|什么意思|没听懂|confused|what do you mean/.test(text)) return 'confused';
  if (/别难过|别担心|没关系|辛苦了|我陪着你|抱抱|听起来.*(难|累|委屈)|that's hard|i'm here/.test(text)) return 'comfort';
  if (/哇|天哪|竟然|居然|没想到|真的假的|不会吧|really\?|wow\b|no way/.test(text)) return 'surprised';
  if (/恭喜|太棒|真棒|好耶|成功了|太好了|开心|高兴|做到了|amazing|wonderful|congrat/.test(text)) return 'happy';
  if (/加油|你可以|我相信你|一步一步|我陪你一起|you can do it|believe in you/.test(text)) return 'encourage';
  if (/我做到了|我很满意|这下稳了|交给我吧|看我的|proud of|nailed it/.test(text)) return 'proud';
  if (/开个玩笑|逗你|嘿嘿|骗你的|才怪|just kidding|teasing/.test(text)) return 'playful';
  if (/我在听|你慢慢说|我认真听|继续说|听你说|i'm listening|go on/.test(text)) return 'listen';
  if (/喜欢你|爱你|想你|心疼你|最喜欢|love you|miss you/.test(text)) return 'shy';
  if (/[？?]|吗[？?！!。]?$|是不是|要不要|怎么样|可以吗|对不对/.test(text)) return 'curious';
  if (/让我想想|我想一想|仔细想|考虑一下|我推测|可能是|也许|不太确定|let me think|maybe\b/.test(text)) return 'thinking';
  if (/重要的是|必须|务必|安全起见|严肃地说|请特别注意|the key point|strictly speaking/.test(text)) return 'serious';
  if (/不可以|不能这样|先别|不要|拒绝|不建议|千万别|不行|won't|shouldn't|don't do/.test(text)) return 'no';
  if (/首先|接下来|原因是|这意味着|具体来说|简单来说|步骤是|可以这样|例如|for example|first,|next,/.test(text)) return 'explain';
  if (/我会|我来|记得|注意|已经|现在|可以|需要|完成了|好的/.test(text)) return 'talk';
  return 'talk';
}

export type MoodLike = { mood: number; affection: number; energy: number };

/**
 * Pick a portrait motion that shows how chatting changed her mood.
 * Returns null when nothing notable happened, so the pet does not twitch on every event.
 */
export function classifyMoodMotion(state: MoodLike, previous?: MoodLike | null): PetMotion | null {
  const mood = state.mood;
  const affection = state.affection;
  const energy = state.energy;
  const moodDelta = previous ? mood - previous.mood : 0;
  const affectionDelta = previous ? affection - previous.affection : 0;
  const energyDelta = previous ? energy - previous.energy : 0;
  if (energy <= 18) return 'comfort';
  if (moodDelta >= 6) return mood >= 80 ? 'proud' : 'happy';
  if (moodDelta <= -6) return 'sorry';
  if (affectionDelta >= 5) return 'shy';
  if (energyDelta <= -8) return 'comfort';
  if (mood >= 82) return 'proud';
  if (mood >= 68) return 'happy';
  if (mood <= 28) return 'comfort';
  if (energy <= 35) return 'thinking';
  return null;
}
