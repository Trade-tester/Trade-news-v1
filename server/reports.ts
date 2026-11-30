import PDFDocument from 'pdfkit';
import {
  computeHistoricalEvaluation,
  getAllSources,
  getLatencyAggregates,
  getLatestIndexSnapshots,
  queryNewsItems,
} from './db.js';

export async function generateIntelligencePdfBuffer(range: 'daily' | 'weekly'): Promise<Buffer> {
  const hours = range === 'weekly' ? 24 * 7 : 24;
  const dateFrom = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const { items } = queryNewsItems({ dateFrom, limit: 150 });
  const snapshots = getLatestIndexSnapshots();
  const sources = getAllSources();
  const latencies = getLatencyAggregates();
  const evaluation = computeHistoricalEvaluation();

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const istNow = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';

    doc.fontSize(18).font('Helvetica-Bold').text(`DalalWire ${range === 'weekly' ? 'Weekly' : 'Daily'} Market Intelligence Report`);
    doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Generated: ${istNow} | Scope: NIFTY 50, BANK NIFTY, SENSEX`);
    doc.moveDown(1);

    // Index Snapshots
    doc.fillColor('#0F172A').fontSize(13).font('Helvetica-Bold').text('1. Index Snapshots & Status');
    doc.moveDown(0.4);
    doc.fontSize(10).font('Helvetica');
    if (snapshots.length === 0) {
      doc.text('No live index snapshots recorded yet.');
    } else {
      for (const s of snapshots) {
        const chg = s.changePct !== null ? `${s.changePct >= 0 ? '+' : ''}${s.changePct}%` : 'N/A';
        doc.text(`${s.displayName}: ${s.lastPrice ?? 'N/A'} (${chg}) — Market Status: ${s.marketStatus}`);
      }
    }
    doc.moveDown(1);

    // Measured Performance
    doc.fontSize(13).font('Helvetica-Bold').text('2. Measured Collection & Latency Performance');
    doc.moveDown(0.4);
    doc.fontSize(10).font('Helvetica');
    doc.text(`Total Stored Articles: ${latencies.totalArticles} | Critical: ${latencies.criticalCount} | High: ${latencies.highCount}`);
    doc.text(`Average Source-to-Detection Delay: ${latencies.avgDetectionDelayMs !== null ? `${(latencies.avgDetectionDelayMs / 1000).toFixed(1)}s` : 'Unavailable'}`);
    doc.text(`Average Stage A Classification Latency: ${latencies.avgStageALatencyMs !== null ? `${latencies.avgStageALatencyMs}ms` : 'N/A'}`);
    doc.text(`Average Alert Dispatch Latency: ${latencies.avgAlertLatencyMs !== null ? `${latencies.avgAlertLatencyMs}ms` : 'N/A'}`);
    doc.text(`Healthy Sources: ${sources.filter((s) => s.status === 'healthy').length}/${sources.length}`);
    doc.moveDown(1);

    // Priority Developments
    const keyItems = items.filter((i) => i.priority === 'CRITICAL' || i.priority === 'HIGH').slice(0, 20);
    const displayItems = keyItems.length > 0 ? keyItems : items.slice(0, 15);
    doc.fontSize(13).font('Helvetica-Bold').text(`3. Key Developments (${range === 'weekly' ? 'Last 7 Days' : 'Last 24 Hours'})`);
    doc.moveDown(0.4);

    if (displayItems.length === 0) {
      doc.fontSize(10).font('Helvetica').text('No articles captured in this period yet.');
    } else {
      for (const item of displayItems) {
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#0F172A').text(`[${item.priority} | ${item.sentiment}] ${item.headline}`);
        doc.fontSize(9).font('Helvetica').fillColor('#475569').text(
          `Source: ${item.sourceName} | Category: ${item.category} | Indices: ${item.affectedIndices.join(', ')} | Status: ${item.analysisStatus}`,
        );
        doc.fontSize(9).fillColor('#1E293B').text(item.summary.slice(0, 260));
        doc.moveDown(0.5);
      }
    }

    doc.moveDown(0.8);
    doc.fontSize(13).font('Helvetica-Bold').fillColor('#0F172A').text('4. Historical Accuracy & Methodology Disclaimer');
    doc.moveDown(0.3);
    doc.fontSize(9).font('Helvetica').fillColor('#334155').text(
      `Evaluated pairs: ${evaluation.totalEvaluated} | Directional matches: ${evaluation.directionalMatchCount} | Volatility-only: ${evaluation.volatilityOnlyCount} | Insufficient window: ${evaluation.insufficientDataCount}`,
    );
    doc.text(evaluation.disclaimer);

    doc.end();
  });
}
