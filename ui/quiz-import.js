async function readQuizWorkbook(file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose an Excel workbook saved as .xlsx.');
  if (file.size > 2 * 1024 * 1024) throw new Error('Choose a workbook of 2 MB or less.');
  let sheets;
  try {
    sheets = await window.readXlsxFile(file, {worker: false});
  } catch {
    throw new Error('This workbook could not be read. Open it in Excel and save it as .xlsx.');
  }
  const sheet = sheets.find(item => item.sheet.trim().toLowerCase() === 'questions') || sheets[0];
  const [header = [], ...rows] = sheet?.data || [];
  const columns = header.map(value => String(value ?? '').trim().toLowerCase());
  const required = ['question', 'option a', 'option b', 'option c', 'option d', 'correct answer'];
  for (const name of required) {
    if (columns.indexOf(name) < 0) throw new Error('Missing column “' + name + '”. See the Excel template.');
    if (columns.indexOf(name) !== columns.lastIndexOf(name)) throw new Error('Column “' + name + '” occurs twice.');
  }
  const questions = [];
  for (const [index, row] of rows.entries()) {
    if (!row.some(value => value != null && String(value).trim())) continue;
    const get = name => String(row[columns.indexOf(name)] ?? '').trim();
    const answer = get('correct answer').toUpperCase();
    const question = {prompt: get('question'), options: required.slice(1,5).map(get),
      correct: /^[1-4]$/.test(answer) ? Number(answer)-1 : ['A','B','C','D'].indexOf(answer),
      topic: get('topic'), explanation: get('explanation')};
    try { questions.push(validateQuestion(question, questions.length)); }
    catch (error) { throw new Error('Excel row ' + (index + 2) + ' · ' + error.message); }
  }
  return validateQuizBank(questions);
}
