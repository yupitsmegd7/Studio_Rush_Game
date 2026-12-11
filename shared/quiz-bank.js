// Shared by the presenter's importer and the server. The returned fields are the only ones persisted.
const MAX_QUIZ_QUESTIONS = 100;

function validateQuestion(question, index) {
  function invalid(message) {
    throw new Error('Question ' + (index + 1) + ' ' + message);
  }
  function textField(value, max, field, optional = false) {
    if (optional && value == null) return '';
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.trim().length > max) {
      invalid('needs ' + field + ' of up to ' + max + ' characters.');
    }
    return value.trim();
  }
  if (!question || typeof question !== 'object') invalid('is missing.');
  const prompt = textField(question.prompt, 1000, 'a question');
  if (!Array.isArray(question.options) || question.options.length !== 4) invalid('needs four options.');
  const options = question.options.map(value => textField(value, 300, 'an option'));
  if (new Set(options.map(value => value.toLowerCase())).size !== 4) invalid('needs four different options.');
  if (!Number.isInteger(question.correct) || question.correct < 0 || question.correct > 3) invalid('needs a correct answer from A to D.');
  return {id: 'import-' + (index + 1), prompt, options, correct: question.correct,
    topic: textField(question.topic, 120, 'a topic', true) || 'Question ' + (index + 1),
    explanation: textField(question.explanation, 2000, 'an explanation', true)};
}
function validateQuizBank(questions) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > MAX_QUIZ_QUESTIONS) {
    throw new Error('Use 1–' + MAX_QUIZ_QUESTIONS + ' questions per room.');
  }
  return questions.map(validateQuestion);
}
