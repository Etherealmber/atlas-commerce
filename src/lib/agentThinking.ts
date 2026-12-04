/** Presentation only: these messages never describe actual model/tool activity. */
const COMMON = ['Réflexion', 'Je rassemble les idées', 'Je prépare la réponse', 'Je fais le point', 'Je pèse les options', 'Je relie les indices', 'Je vérifie le contexte', 'Je prends un instant', 'Je mets les idées en ordre', 'Je cherche la bonne formule', 'Je clarifie les détails', 'Je construis la réponse', 'Je déroule le fil', 'Je trie les informations', 'Je peaufine', 'Je réfléchis encore', 'Je rassemble les pièces', 'Je fais mijoter les idées', 'Je prépare les ingrédients', 'Je dose les détails', 'Je remue les idées', 'Je laisse infuser', 'Je mets une pincée de précision', 'Je passe au crible', 'Je trouve le bon angle', 'Je trace le chemin', 'Je réunis les éléments', 'Je garde le cap', 'Je fais une dernière vérification', 'Un peu de zeste'];
const HARD = ['Je plonge plus profondément', 'Je compare les pistes', 'Je démêle les détails', 'Je teste les hypothèses', 'Je prends du recul'];
const RARE = ['Je consulte la recette secrète', 'Je polis une idée brillante', 'Je convoque les neurones'];
const ULTRA = ['Une licorne vérifie les calculs', 'Le grand chef des idées est en cuisine'];
export function pickThinkingLabel(hard: boolean, random = Math.random): string {
  const roll = random();
  const choices = roll < .01 ? ULTRA : roll < .08 ? RARE : hard && roll < .33 ? HARD : COMMON;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}
