// PC 저장소의 한 주 결과를 웹앱 "가져오기"가 읽는 파일 모양으로 만든다.
function buildRunFile(state, weekId) {
  const w = state.weeks.find((x) => x.id === weekId);
  if (!w) throw new Error('해당 주의 추천이 없습니다: ' + weekId);
  const { id, period_start, period_end, generated_at, note, references } = w;
  return {
    format: 'cooling-radar-run',
    week: { id, period_start, period_end, generated_at, note: note || '', references: references || [] },
    papers: w.papers.map((slug) => state.papers[slug]),
  };
}

module.exports = { buildRunFile };
