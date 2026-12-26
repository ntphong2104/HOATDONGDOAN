import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EventFinalReportPanel from '@/components/EventFinalReportPanel';
import DriveBackfillPanel from '@/components/DriveBackfillPanel';
import type { Event } from '@/lib/types';

describe('New UI Components — EventFinalReportPanel & DriveBackfillPanel', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test('EventFinalReportPanel shows exempt official badge for ĐTN events and hides submission form', () => {
    const dtnEvent: Event = {
      event_id: 'ev-dtn-1',
      event_name: 'Ngày hội Đoàn Trường',
      requires_final_report: false,
      final_report_status: 'not_required',
      attendance_finalized: true,
    };

    render(<EventFinalReportPanel event={dtnEvent} canReview={true} />);
    expect(screen.getByText(/ĐTN — Tính chính thức ngay/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Dán link Google Drive Báo cáo tổng kết/i)).not.toBeInTheDocument();
  });

  test('EventFinalReportPanel blocks non-Google-Drive links (Canva/Notion) directly in UI', async () => {
    const unitEvent: Event = {
      event_id: 'ev-lcd-1',
      event_name: 'Hội thảo LCĐ CNTT',
      requires_final_report: true,
      final_report_status: 'pending',
      attendance_finalized: false,
    };
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as any;

    render(<EventFinalReportPanel event={unitEvent} canReview={false} />);
    const input = screen.getByPlaceholderText(/Dán link Google Drive Báo cáo tổng kết/i);
    const mediaInput = screen.getByPlaceholderText(/Link Folder Ảnh \/ Video minh chứng/i);
    fireEvent.change(input, { target: { value: 'https://www.canva.com/design/DAF123/view' } });
    fireEvent.change(mediaInput, { target: { value: 'https://drive.google.com/drive/folders/1MediaFolder123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Nộp Báo cáo tổng kết/i }));

    expect(await screen.findByText(/Không chấp nhận link ngoài/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      '/api/events/ev-lcd-1/final-report',
      expect.anything()
    );
  });

  test('EventFinalReportPanel allows Youth Union to confirm submitted report and finalize attendance', async () => {
    const submittedEvent: Event = {
      event_id: 'ev-lcd-2',
      event_name: 'Workshop CLB ATTT',
      requires_final_report: true,
      final_report_status: 'submitted',
      final_report_url: 'https://drive.google.com/file/d/1ValidReport123456789/view',
      attendance_finalized: false,
    };
    const onUpdated = jest.fn();
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        message: 'Đã xác nhận báo cáo tổng kết và CHỐT chính thức!',
        data: { final_report_status: 'approved', attendance_finalized: true },
      }),
    })) as any;

    render(
      <EventFinalReportPanel event={submittedEvent} canReview={true} onUpdated={onUpdated} />
    );

    const approveBtn = screen.getByRole('button', {
      name: /Xác nhận BCTK & Chốt điểm danh chính thức/i,
    });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ final_report_status: 'approved', attendance_finalized: true })
      );
    });
  });

  test('DriveBackfillPanel renders summary counts and triggers backfill batch sync', async () => {
    global.fetch = jest.fn(async (_url: any, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { processedCount: 2, syncedCount: 2, failedCount: 0, externalCount: 0, results: [] },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            configured: true,
            authMode: 'oauth2',
            archiveOwnerEmail: 'doanthanhnien@ptithcm.edu.vn',
            summary: { totalWithPlan: 10, synced: 8, pending: 2, failed: 0, external: 0 },
            failedItems: [],
          },
        }),
      };
    }) as any;

    render(<DriveBackfillPanel />);
    const syncBtn = await screen.findByRole('button', { name: /Đồng bộ hồ sơ cũ \(2\)/i });
    expect(syncBtn).not.toBeDisabled();
    fireEvent.click(syncBtn);

    expect(
      await screen.findByText(/Hoàn tất lượt đồng bộ: 2\/2 hồ sơ đã lưu vào kho Drive Đoàn Trường/i)
    ).toBeInTheDocument();
  });
});
