import ExcelJS from 'exceljs'
import { httpError } from '../utils/httpError.js'

const MCQ_HEADERS = [
  'Question', 'Option A', 'Option B', 'Option C', 'Option D',
  'Option E (optional)', 'Option F (optional)', 'Correct Answer',
]
const ESSAY_HEADERS = ['Question']

const cellText = (cell) => {
  const v = cell?.value
  if (v == null) return ''
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim()
    if ('result' in v) return String(v.result ?? '').trim()
    if ('text' in v) return String(v.text ?? '').trim()
    return ''
  }
  return String(v).trim()
}

const styleHeader = (row) => {
  row.height = 24
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } }
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true }
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } }
  })
}

const buildInstructions = (sheet, type) => {
  sheet.columns = [{ width: 110 }]
  const lines = type === 'mcq'
    ? [
        ['MCQ QUESTION TEMPLATE', true],
        ['', false],
        ['1. Open the "Questions" tab.', false],
        ['2. Write one question per row. Put the full question in column A.', false],
        ['3. Put each option in its own Option column. You need at least two options.', false],
        ['4. In "Correct Answer", type the letter of the correct option (A, B, C, D, E or F).', false],
        ['5. Delete the example row before uploading, or leave it — rows starting with "Example:" are ignored.', false],
        ['6. Save the file as .xlsx, then upload it in the Exam builder.', false],
        ['', false],
        ['Do not rename the "Questions" sheet or change the column headings.', false],
      ]
    : [
        ['ESSAY QUESTION TEMPLATE', true],
        ['', false],
        ['1. Open the "Questions" tab.', false],
        ['2. Write one essay question per row in column A.', false],
        ['3. Delete the example row before uploading, or leave it — rows starting with "Example:" are ignored.', false],
        ['4. Save the file as .xlsx, then upload it in the Exam builder.', false],
        ['', false],
        ['Do not rename the "Questions" sheet or change the column headings.', false],
      ]
  lines.forEach(([text, bold], i) => {
    const cell = sheet.getCell(i + 1, 1)
    cell.value = text
    cell.font = bold ? { bold: true, size: 14, color: { argb: 'FF0F172A' } } : { size: 11, color: { argb: 'FF334155' } }
    cell.alignment = { wrapText: true, vertical: 'middle' }
  })
  sheet.getRow(1).height = 30
}

export const downloadExamTemplate = async (req, res, next) => {
  try {
    const type = req.params.type === 'essay' ? 'essay' : 'mcq'
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'GTS School Management System'
    workbook.created = new Date()

    const instructions = workbook.addWorksheet('Instructions')
    buildInstructions(instructions, type)

    const sheet = workbook.addWorksheet('Questions')
    const headers = type === 'mcq' ? MCQ_HEADERS : ESSAY_HEADERS
    sheet.addRow(headers)
    styleHeader(sheet.getRow(1))
    sheet.views = [{ state: 'frozen', ySplit: 1 }]
    headers.forEach((h, i) => {
      sheet.getColumn(i + 1).width = type === 'mcq' && i === 0 ? 60 : (i === 0 ? 80 : 22)
    })

    if (type === 'mcq') {
      sheet.addRow([
        'Example: What is 2 + 2?', '3', '4', '5', '6', '', '', 'B',
      ])
      sheet.getRow(2).eachCell((cell) => {
        cell.font = { italic: true, color: { argb: 'FF94A3B8' } }
      })
      sheet.getCell(2, 8).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"A,B,C,D,E,F"'],
        prompt: 'Choose A–F',
        promptTitle: 'Correct answer',
        error: 'Use a letter A–F',
        errorTitle: 'Invalid answer',
        showErrorMessage: true,
      }
      for (let r = 2; r <= 500; r++) {
        sheet.getCell(r, 8).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: ['"A,B,C,D,E,F"'],
          showErrorMessage: true,
          error: 'Use a letter A–F',
          errorTitle: 'Invalid answer',
        }
      }
    } else {
      sheet.addRow(['Example: Explain the meaning of grace in your own words.'])
      sheet.getRow(2).eachCell((cell) => {
        cell.font = { italic: true, color: { argb: 'FF94A3B8' } }
      })
    }

    const buffer = await workbook.xlsx.writeBuffer()
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${type}_questions_template.xlsx"`)
    res.end(Buffer.from(buffer))
  } catch (error) {
    next(error)
  }
}

export const uploadExamTemplate = async (req, res, next) => {
  try {
    if (!req.file) throw httpError(400, 'No Excel file uploaded')
    const type = req.params.type === 'essay' ? 'essay' : 'mcq'
    const workbook = new ExcelJS.Workbook()
    try {
      await workbook.xlsx.load(req.file.buffer)
    } catch {
      throw httpError(400, 'Could not read that file. Upload a valid .xlsx template.')
    }

    const sheet = workbook.getWorksheet('Questions') || workbook.worksheets[0]
    if (!sheet) throw httpError(400, 'The workbook has no Questions sheet')

    const headerRow = sheet.getRow(1)
    const headers = []
    headerRow.eachCell((cell, colNumber) => {
      headers[colNumber] = cellText(cell).toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/[\s_]+/g, ' ').trim()
    })
    // headers is 1-indexed (headers[colNumber]), so findIndex already
    // returns the actual spreadsheet column number.
    const findCol = (...names) => headers.findIndex((h) => h && names.includes(h))

    const questionCol = findCol('question', 'question text')
    if (!questionCol) throw httpError(400, 'The Questions sheet needs a "Question" column')

    const optionCols = ['option a', 'option b', 'option c', 'option d', 'option e', 'option f']
      .map((name) => findCol(name))
    if (type === 'mcq' && (!optionCols[0] || !optionCols[1])) {
      throw httpError(400, 'MCQ template needs at least "Option A" and "Option B" columns')
    }
    const correctCol = findCol('correct answer', 'correct', 'answer')

    const questions = []
    let skipped = 0
    const lastRow = sheet.rowCount

    for (let r = 2; r <= lastRow; r++) {
      const row = sheet.getRow(r)
      const text = cellText(row.getCell(questionCol))
      if (!text) continue
      if (/^example\s*:/i.test(text)) { skipped++; continue }

      if (type === 'essay') {
        questions.push({ text })
        continue
      }

      const options = optionCols
        .map((col, i) => ({ key: String.fromCharCode(65 + i), label: col ? cellText(row.getCell(col)) : '' }))
        .filter((o) => o.label)
      if (options.length < 2) { skipped++; continue }

      let correct = correctCol ? cellText(row.getCell(correctCol)).toUpperCase().slice(0, 1) : 'A'
      if (!options.some((o) => o.key === correct)) correct = 'A'
      questions.push({ text, options, correctAnswer: correct })
    }

    if (!questions.length) throw httpError(400, 'No valid questions found. Check the Questions tab.')
    res.json({ questions, count: questions.length, skipped })
  } catch (error) {
    next(error)
  }
}
