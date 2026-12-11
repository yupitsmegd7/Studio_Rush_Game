// Reads the exact isolated SQLite file used by the HTTP integration server.
export async function verifyPersisted(path, mark) {
  const { DatabaseSync } = await import('node:sqlite');
  const { default: assert } = await import('node:assert/strict');
  const db = new DatabaseSync(path,{readOnly:true});
  try{
    const rounds=db.prepare('SELECT * FROM rounds WHERE room_id=? AND number=?').all(mark.room_id,mark.round_number);
    assert.equal(rounds.length,1,'One persisted round number');
    const round=rounds[0];
    assert.equal(round.id,mark.round_id,'Stored round identity');
    const submissions=db.prepare('SELECT * FROM submissions WHERE room_id=? AND round_number=?').all(mark.room_id,mark.round_number);
    const participants=new Set(submissions.map(row=>row.participant_id));
    assert.equal(participants.size,submissions.length,'At most one submission per participant');
    assert(submissions.every(row=>row.round_id===round.id&&row.accepted_at>=round.opened_at&&row.accepted_at<=round.deadline_at));
    const correct=submissions.filter(row=>row.is_correct);
    assert(correct.length<=1,'At most one accepted correct answer');
    if(round.phase!=='VOID'){
      assert.equal(round.submission_count,submissions.length,'Persisted submission counter');
      assert.equal(round.winner_id,correct[0]?.participant_id||null);
      assert.equal(round.winning_submission_id,correct[0]?.id||null);
      if(correct.length){
        assert.equal(round.closed_at,correct[0].accepted_at);
        assert.equal(round.outcome,'WINNER');
      }
      if('expected_winner_id'in mark)assert.equal(round.winner_id,mark.expected_winner_id);
      if('expected_submissions'in mark)assert.equal(submissions.length,mark.expected_submissions);
    }
    const rows=db.prepare('SELECT * FROM receipts WHERE room_id=? AND round_id=?').all(mark.room_id,round.id);
    for(const sub of submissions){
      const receipt=rows.find(r=>r.participant_id===sub.participant_id&&r.request_key===sub.request_key);
      assert(receipt);
      assert.equal(receipt.response_time_ms,sub.accepted_at-round.opened_at);
      assert.equal(receipt.result,sub.is_correct?'WON':'INCORRECT');
    }
    return {round_rows:rounds.length,submission_rows:submissions.length,unique_participants:participants.size,
      correct_rows:correct.length,receipt_rows:rows.length,winner_matches_submission:round.phase==='VOID'?null:true};
  }finally{db.close();}
}
