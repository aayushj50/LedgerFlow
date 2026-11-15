// Retired: transaction information is processed locally in LedgerFlow.
export default function handler(req,res){ res.setHeader('Cache-Control','no-store'); return res.status(410).json({error:'This endpoint is retired. LedgerFlow processes transaction data locally.'}); }
