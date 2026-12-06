// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { classifyMoodMotion, classifyPetMotion, splitAssistantSentences } from './pet-motion';

describe('pet sentence motions', () => {
  it('splits Chinese and English sentences while keeping their punctuation', () => {
    expect(splitAssistantSentences('你好！Good morning.\n我们开始吧？')).toEqual(['你好！', 'Good morning.', '我们开始吧？']);
  });

  it.each([
    ['你好呀！', 'greet'],
    ['今天做得太棒了！', 'happy'],
    ['别难过，我陪着你。', 'comfort'],
    ['你想试试这个办法吗？', 'curious'],
    ['哇，竟然成功了！', 'surprised'],
    ['抱歉，是我疏忽了。', 'sorry'],
    ['让我想想怎么安排。', 'thinking'],
    ['晚安，回头见。', 'farewell'],
    ['我也很喜欢你。', 'shy'],
    ['先别这样做。', 'no'],
    ['首先检查输入，再看结果。', 'explain'],
    ['我会继续帮你整理。', 'talk'],
    ['我有点不太明白，这是什么意思？', 'confused'],
    ['安全起见，请特别注意这个步骤。', 'serious'],
    ['加油，我相信你可以做到。', 'encourage'],
    ['交给我吧，看我的。', 'proud'],
    ['嘿嘿，刚才是逗你的。', 'playful'],
    ['你慢慢说，我在认真听。', 'listen'],
  ] as const)('maps "%s" to %s', (sentence, expected) => {
    expect(classifyPetMotion(sentence)).toBe(expected);
  });
});

describe('mood-driven portrait motions', () => {
  const base = { mood: 60, affection: 40, energy: 80 };

  it('falls back to comfort when energy is almost gone', () => {
    expect(classifyMoodMotion({ ...base, energy: 12 })).toBe('comfort');
  });

  it('celebrates a clear mood jump', () => {
    expect(classifyMoodMotion({ ...base, mood: 70 }, base)).toBe('happy');
    expect(classifyMoodMotion({ ...base, mood: 86 }, base)).toBe('proud');
  });

  it('looks sorry when mood drops', () => {
    expect(classifyMoodMotion({ ...base, mood: 50 }, base)).toBe('sorry');
  });

  it('acts shy when affection rises', () => {
    expect(classifyMoodMotion({ ...base, affection: 47 }, base)).toBe('shy');
  });

  it('idles when nothing changed and the mood is ordinary', () => {
    expect(classifyMoodMotion(base)).toBeNull();
    expect(classifyMoodMotion(base, base)).toBeNull();
  });

  it('expresses standing high/low mood even without a delta', () => {
    expect(classifyMoodMotion({ ...base, mood: 90 })).toBe('proud');
    expect(classifyMoodMotion({ ...base, mood: 24 })).toBe('comfort');
  });
});
