/** 仕様 DD-14 のエラー・警告コード。メッセージは「何が起きたか＋どうすればよいか」。 */
export const MESSAGES = {
  'E-PRG-002': 'この施工区分はすでに承認待ちです。承認・却下が済んでから起票してください。',
  'E-PRG-003': '起票した人は承認できません。別の承認者に依頼してください（二者確認）。',
  'E-PRG-004': '承認・却下できる役割ではありません。承認者（owner）で操作してください。',
  'E-PRG-005': '対象の出来形が見つからないか、すでに処理済みです。',
  'E-PRG-006': '施工区分が見つかりません。IDを確かめてください。',
  'E-PRG-007': '確認日・証跡の種類・証跡メモを入力してください。',
  'E-PRG-008': '取消できるのは起票した本人だけです。',
  'E-PRG-009': '起票できる役割ではありません。現場担当（site-staff）で操作してください。',
  'E-PRG-010':
    '数量が正しくありません。0以上の数値（数量の起票は0より大きい値）を入力してください。',
  'E-PRG-011': 'この出来形IDはすでに使われています。別のIDで起票してください。',
  'E-ING-001':
    'DXFとして読めませんでした。ファイル形式を確かめ、DWG・SXFはDXFに変換してから読み込んでください。',
  'E-ING-003': '必須の列が見つかりません。列の対応づけで指定してください。',
  'E-ING-004': 'CSVとして読めませんでした。文字コードと区切り文字を確かめてください。',
  'E-STO-002': 'JSONに必須の項目がありません。書き出し元の版を確かめてください。',
  'E-STO-003': 'IDの重複または参照切れがあります。一覧を確認してください。',
  'E-AUD-001': '監査ログの連鎖が切れています。改ざんの疑いがあります。DX推進に連絡してください。',
  'E-SEC-001': '施工区分IDの形式が正しくありません（例 R01-RVT-B）。',
} as const;

export type ErrorCode = keyof typeof MESSAGES;

export class D25Error extends Error {
  readonly code: ErrorCode;
  readonly detail?: unknown;
  constructor(code: ErrorCode, detail?: unknown) {
    super(MESSAGES[code]);
    this.name = 'D25Error';
    this.code = code;
    this.detail = detail;
  }
}
