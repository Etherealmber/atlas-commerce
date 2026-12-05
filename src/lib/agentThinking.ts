import type { Lang } from '../i18n/core';

// English verbs documented by the Claude Code community; translations are Atlas adaptations.
// These labels are decorative and do not claim to describe actual model activity.
type Label = readonly [string, string, string]; // English, French, Arabic
const COMMON: Label[] = [
  ['Thinking', 'Réflexion', 'تفكير'], ['Pondering', 'Méditation', 'تأمل'],
  ['Considering', 'Examen', 'تدبّر'], ['Contemplating', 'Contemplation', 'تمعّن'],
  ['Musing', 'Rêverie', 'تفكّر'], ['Ruminating', 'Cogitation', 'تروٍّ'],
  ['Cogitating', 'Réflexion approfondie', 'تفكير عميق'], ['Deliberating', 'Délibération', 'مداولة'],
  ['Calculating', 'Calcul', 'حساب'], ['Computing', 'Traitement', 'معالجة'],
  ['Synthesizing', 'Synthèse', 'تلخيص'], ['Assembling', 'Assemblage', 'تجميع'],
  ['Crafting', 'Élaboration', 'صياغة'], ['Composing', 'Composition', 'تأليف'],
  ['Creating', 'Création', 'ابتكار'], ['Imagining', 'Imagination', 'تخيّل'],
  ['Inferring', 'Déduction', 'استنتاج'], ['Deciphering', 'Décryptage', 'فكّ الرموز'],
  ['Unravelling', 'Démêlage', 'تفكيك'], ['Weaving', 'Tissage', 'نسج'],
  ['Brewing', 'Infusion', 'اختمار'], ['Simmering', 'Mijotage', 'طهي هادئ'],
  ['Marinating', 'Marinade', 'نقع'], ['Cooking', 'Préparation', 'تحضير'],
  ['Whisking', 'Fouettage', 'خفق'], ['Zesting', 'Zeste', 'بشر'],
  ['Percolating', 'Percolation', 'ترشيح'], ['Germinating', 'Germination', 'إنبات'],
  ['Wandering', 'Flânerie', 'تجوّل'], ['Meandering', 'Vagabondage', 'تجوّل هادئ'],
  ['Tinkering', 'Bricolage', 'تجريب'], ['Doodling', 'Gribouillage', 'خربشة'],
  ['Exploring', 'Exploration', 'استكشاف'], ['Gathering', 'Rassemblement', 'جمع'],
];
const HARD: Label[] = [
  ['Cerebrating', 'Cogitation intense', 'تفكير مكثّف'], ['Crystallizing', 'Cristallisation', 'بلورة'],
  ['Untangling', 'Démêlage', 'فكّ التشابك'], ['Orchestrating', 'Orchestration', 'تنسيق'],
  ['Triangulating', 'Triangulation', 'تثليث'],
];
const RARE: Label[] = [['Booping', 'Petit bip', 'نقرة لطيفة'], ['Frolicking', 'Folâtrerie', 'مرح'], ['Gallivanting', 'Vadrouille', 'تجوّل مرح']];
const ULTRA: Label[] = [['Flibbertigibbeting', 'Pirouettes', 'مرح عجيب'], ['Whatchamacalliting', 'Machin-chose', 'ما اسم ذلك الشيء']];
export function pickThinkingLabel(hard: boolean, lang: Lang = 'fr', random = Math.random): string {
  const roll = random();
  const choices = roll < .01 ? ULTRA : roll < .08 ? RARE : hard && roll < .33 ? HARD : COMMON;
  const entry = choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
  return entry[lang === 'en' ? 0 : lang === 'ar' ? 2 : 1];
}
