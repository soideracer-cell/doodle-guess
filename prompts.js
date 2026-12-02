import { actionGroups, oddRelayGroups, originalGroups, partnerGroups, professionGroups, seasonGroups, smallThingGroups, translatedGroups } from './question-packs.js';
import { normalizeAnswer } from './normalize-answer.js';

export { normalizeAnswer };

const baseQuestions = [
  ['daily', '雨伞', '生活用品', '防雨用品', ['伞', '雨傘']],
  ['daily', '牙刷', '生活用品', '洗漱用品'],
  ['daily', '时钟', '生活用品', '计时用品', ['钟', '挂钟']],
  ['daily', '剪刀', '生活用品', '文具'],
  ['daily', '铅笔', '生活用品', '书写工具'],
  ['daily', '书包', '生活用品', '收纳用品'],
  ['daily', '台灯', '生活用品', '照明用品'],
  ['daily', '茶壶', '生活用品', '厨房用品'],
  ['daily', '房子', '建筑', '居住建筑', ['房屋']],
  ['daily', '雨衣', '生活用品', '防雨用品'],
  ['daily', '梳子', '生活用品', '洗漱用品', ['梳']],
  ['daily', '沙漏', '生活用品', '计时用品'],
  ['daily', '订书机', '生活用品', '文具'],
  ['daily', '钢笔', '生活用品', '书写工具'],
  ['daily', '行李箱', '生活用品', '收纳用品', ['旅行箱']],
  ['daily', '手电筒', '生活用品', '照明用品', ['手电']],
  ['daily', '平底锅', '生活用品', '厨房用品'],
  ['daily', '蒙古包', '建筑', '居住建筑'],
  ['nature', '太阳', '自然', '天体'],
  ['nature', '树', '自然', '植物', ['树木']],
  ['nature', '云', '自然', '天空景象', ['云朵']],
  ['nature', '鱼', '动物', '水生动物'],
  ['nature', '兔子', '动物', '哺乳动物', ['兔']],
  ['nature', '蝴蝶', '动物', '昆虫'],
  ['nature', '企鹅', '动物', '鸟类'],
  ['nature', '乌龟', '动物', '爬行动物'],
  ['nature', '螃蟹', '动物', '水生动物', ['蟹']],
  ['nature', '月亮', '自然', '天体', ['月球']],
  ['nature', '向日葵', '自然', '植物'],
  ['nature', '彩虹', '自然', '天空景象'],
  ['nature', '海豚', '动物', '水生动物'],
  ['nature', '松鼠', '动物', '哺乳动物'],
  ['nature', '蜻蜓', '动物', '昆虫'],
  ['nature', '猫头鹰', '动物', '鸟类'],
  ['nature', '蛇', '动物', '爬行动物'],
  ['music', '吉他', '乐器', '弦乐器', ['六弦琴']],
  ['music', '小提琴', '乐器', '弦乐器'],
  ['music', '二胡', '乐器', '弦乐器'],
  ['music', '钢琴', '乐器', '键盘乐器'],
  ['music', '手风琴', '乐器', '键盘乐器'],
  ['music', '扬琴', '乐器', '打击乐器'],
  ['music', '铃鼓', '乐器', '打击乐器'],
  ['music', '小号', '乐器', '管乐器', ['小喇叭']],
  ['music', '长笛', '乐器', '管乐器'],
].map(([theme, answer, category, subcategory, aliases = []]) => ({ theme, answer, category, subcategory, aliases }));

const groupedQuestions = [...translatedGroups, ...originalGroups, ...actionGroups, ...oddRelayGroups, ...professionGroups, ...seasonGroups, ...partnerGroups, ...smallThingGroups].flatMap(([theme, category, subcategory, words]) =>
  words.split(' ').map(word => {
    const [answer, ...aliases] = word.split('/');
    return { theme, answer, category, subcategory, aliases };
  }));
// Optional scenes are written for this project and kept out of the mixed pool.
const scenes = [
  ['猫偷鱼', '动物场景', '宠物在家', ['小猫偷鱼']],
  ['狗叼拖鞋', '动物场景', '宠物在家', ['小狗叼拖鞋']],
  ['鸭子带娃过河', '动物场景', '动物在户外', ['鸭妈妈带小鸭过河']],
  ['猴子扔香蕉皮', '动物场景', '动物在户外', ['猴子丢香蕉皮']],
  ['企鹅滑冰', '动物场景', '动物在户外'],
  ['大象喷水', '动物场景', '动物在户外'],
  ['兔子挖洞', '动物场景', '动物在户外', ['兔子打洞']],
  ['熊猫抱竹子', '动物场景', '动物在户外'],
  ['松鼠藏坚果', '动物场景', '动物在户外', ['松鼠存坚果']],
  ['狗追自己的尾巴', '动物场景', '宠物在家', ['小狗追尾巴', '狗追尾巴']],
  ['雨中等公交', '日常场景', '出门做的事', ['下雨等公交车']],
  ['排队买奶茶', '日常场景', '出门做的事', ['买奶茶排队']],
  ['边刷牙边看手机', '日常场景', '家里的事'],
  ['奶奶给猫织围巾', '日常场景', '家里的事', ['给猫织围巾']],
  ['在沙滩上堆城堡', '日常场景', '出门做的事', ['堆沙堡', '沙滩堆城堡']],
  ['一边跑步一边遛狗', '日常场景', '出门做的事', ['跑步遛狗']],
  ['踩着椅子换灯泡', '日常场景', '家里的事', ['站在椅子上换灯泡']],
  ['小孩吹肥皂泡', '日常场景', '家里的事', ['小孩吹泡泡']],
  ['风把帽子吹走了', '意外场景', '刮风惹的祸', ['帽子被风吹跑', '帽子被风吹走']],
  ['风筝挂在树上', '意外场景', '往上看', ['风筝卡在树上']],
  ['冰淇淋掉到地上', '意外场景', '东西掉了或滑倒', ['冰激凌掉地上', '冰淇淋掉地上']],
  ['踩到香蕉皮滑倒', '意外场景', '东西掉了或滑倒', ['踩香蕉皮摔倒', '踩香蕉皮滑倒']],
  ['雨伞被风吹翻', '意外场景', '刮风惹的祸', ['伞被风吹翻']],
  ['热气球撞上云朵', '意外场景', '往上看', ['热气球碰到云']],
].map(([answer, category, subcategory, aliases = []]) => ({ theme: 'scenes', answer, category, subcategory, aliases }));
export const phraseThemes = ['scenes', 'actions', 'odd-relay', 'professions', 'seasons', 'partners'];
export const standaloneThemes = ['idioms', 'small-things', ...phraseThemes];
const questions = [...baseQuestions, ...groupedQuestions, ...scenes];
export const themes = ['mixed', ...new Set(questions.map(question => question.theme))];
export const questionPools = new Map(themes.map(theme => [theme,
  questions.filter(question => theme === 'mixed' ? !standaloneThemes.includes(question.theme) : question.theme === theme),
]));

export function chooseQuestion(theme, excluded = []) {
  const pool = Array.isArray(theme) ? theme : questionPools.get(theme);
  const fresh = pool.filter(question => !excluded.includes(question.answer));
  const choices = fresh.length ? fresh : pool;
  return choices[Math.floor(Math.random() * choices.length)];
}

export function matchesAnswer(question, normalizedWord) {
  return normalizedWord === question.answer || question.aliases.includes(normalizedWord);
}
