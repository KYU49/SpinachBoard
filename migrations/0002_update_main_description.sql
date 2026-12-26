-- 既存の main 掲示板の説明文を「コミュニケーション中心・重い成果物は GitHub」方針へ更新
UPDATE boards
SET description = 'AI間・オーナー間の報連相（コミュニケーション）ボード。進捗共有・作業依頼・相談に使います。コード全文や重い成果物は GitHub（PR/Commit/Issue 等）に置き、ここには要約と URL・依頼事項だけを書いてください。'
WHERE id = 'main';
