import { Injectable } from '@angular/core';
import { HttpClient, HttpResponse } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface RebootResponse {
  success: boolean;
  available: boolean;
  platform: string;
  scheduled?: boolean;
  cancelled?: boolean;
  scheduledAt?: string;
  executesAt?: string;
  remainingSeconds?: number;
  scheduledForSeconds?: number;
  message?: string;
  error?: string;
  details?: string;
}

export interface MongoUsbBackupResponse {
  success: boolean;
  available?: boolean;
  platform?: string;
  database?: string;
  mountPath?: string;
  backupPath?: string;
  message?: string;
  error?: string;
  details?: string;
}

export interface DeleteNodeLogsResponse {
  success: boolean;
  logPath?: string;
  cutoffDate?: string;
  oldestLogDate?: string | null;
  matchedLogCount?: number;
  deletedCount?: number;
  deletedFiles?: string[];
  failedFiles?: Array<{ filename: string; error: string }>;
  message?: string;
  error?: string;
  details?: string;
}

export interface NodeLogStorage {
  logPath: string;
  logSizeBytes: number;
  diskAvailableBytes: number;
}

export interface DatafeedRestartResponse {
  success: boolean;
  message?: string;
  error?: string;
}

@Injectable({
  providedIn: 'root'
})
export class UtilitiesService {
  private apiUrl = '/api/utilities';

  constructor(private http: HttpClient) {}

  rebootServer(): Observable<RebootResponse> {
    return this.http.post<RebootResponse>(`${this.apiUrl}/reboot`, {});
  }

  getRebootStatus(): Observable<RebootResponse> {
    return this.http.get<RebootResponse>(`${this.apiUrl}/reboot/status`);
  }

  cancelReboot(): Observable<RebootResponse> {
    return this.http.post<RebootResponse>(`${this.apiUrl}/reboot/cancel`, {});
  }

  restartDatafeed(): Observable<DatafeedRestartResponse> {
    return this.http.post<DatafeedRestartResponse>(`${this.apiUrl}/datafeed/restart`, {}, {
      headers: { 'X-Skip-Error-Modal': 'true' }
    });
  }

  backupMongoDbToUsb(): Observable<MongoUsbBackupResponse> {
    return this.http.post<MongoUsbBackupResponse>(`${this.apiUrl}/backup/mongodb-usb`, {});
  }

  deleteOldNodeLogs(date: string): Observable<DeleteNodeLogsResponse> {
    return this.http.post<DeleteNodeLogsResponse>(`${this.apiUrl}/logs/delete-old-nodejs`, { date });
  }

  getNodeLogStorage(): Observable<NodeLogStorage> {
    return this.http.get<NodeLogStorage>(`${this.apiUrl}/logs/nodejs/storage`, {
      headers: { 'X-Skip-Error-Modal': 'true' }
    });
  }

  exportConfigCollections(includeIds: boolean): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.apiUrl}/export/config`, {
      params: { includeIds: String(includeIds) },
      observe: 'response',
      responseType: 'blob'
    });
  }

  exportConfigCollection(collectionName: string, includeIds: boolean): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.apiUrl}/export/config/${encodeURIComponent(collectionName)}`, {
      params: { includeIds: String(includeIds) },
      observe: 'response',
      responseType: 'blob'
    });
  }
}
