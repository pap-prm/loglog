/**
 * API клиент для работы с сервером Log Viewer
 */

// Динамическое определение URL API на основе текущего хоста
const getApiBaseUrl = () => {
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }
  
  // Используем относительный путь для API
  // Это работает, если фронтенд и API на одном хосте/порту
  return '/api';
};

const API_BASE_URL = getApiBaseUrl();

export interface LogFileInfo {
  name: string;
  size: number;
  lastModified: string;
  path?: string;
}

export interface AllowedDir {
  path: string;
  exists: boolean;
  readable: boolean;
}

export interface LogFileContent {
  name: string;
  size: number;
  lastModified: string;
  content: string;
}

export interface ServerInfo {
  version: string;
  logsDirectory: string;
  whitelistEnabled: boolean;
  features: {
    upload: boolean;
    download: boolean;
  };
}

export interface ApiResponse<T> {
  success: boolean;
  error?: string;
  details?: string;
  data?: T;
}

/**
 * Получить список файлов логов
 */
export async function fetchLogFiles(dir?: string): Promise<LogFileInfo[]> {
  try {
    const url = dir
      ? `${API_BASE_URL}/files?dir=${encodeURIComponent(dir)}`
      : `${API_BASE_URL}/files`;
    const response = await fetch(url);
    
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Не удалось получить список файлов');
    }
    
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Не удалось получить список файлов');
    }
    
    return data.files;
  } catch (err) {
    console.error('Ошибка получения списка файлов:', err);
    throw err;
  }
}

/**
 * Получить содержимое файла лога
 */
export async function fetchLogFile(filename: string, dir?: string): Promise<LogFileContent> {
  try {
    const url = dir
      ? `${API_BASE_URL}/files/${encodeURIComponent(filename)}?dir=${encodeURIComponent(dir)}`
      : `${API_BASE_URL}/files/${encodeURIComponent(filename)}`;
    const response = await fetch(url);
    
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Не удалось получить файл');
    }
    
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Не удалось получить файл');
    }
    
    return {
      name: data.file.name,
      size: data.file.size,
      lastModified: data.file.lastModified,
      content: data.content
    };
  } catch (err) {
    console.error('Ошибка получения файла:', err);
    throw err;
  }
}

/**
 * Скачать файл лога
 */
export function downloadLogFile(filename: string): void {
  const url = `${API_BASE_URL}/download/${encodeURIComponent(filename)}`;
  window.open(url, '_blank');
}

/**
 * Загрузить файл на сервер
 */
export async function uploadLogFile(file: File): Promise<LogFileInfo> {
  try {
    const formData = new FormData();
    formData.append('file', file);
    
    const response = await fetch(`${API_BASE_URL}/upload`, {
      method: 'POST',
      body: formData
    });
    
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || 'Не удалось загрузить файл');
    }
    
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Не удалось загрузить файл');
    }
    
    return {
      name: data.file.name,
      size: data.file.size,
      lastModified: new Date().toISOString()
    };
  } catch (err) {
    console.error('Ошибка загрузки файла:', err);
    throw err;
  }
}

/**
 * Получить информацию о сервере
 */
export async function fetchServerInfo(): Promise<ServerInfo> {
  try {
    const response = await fetch(`${API_BASE_URL}/info`);
    
    if (!response.ok) {
      throw new Error('Не удалось получить информацию о сервере');
    }
    
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Не удалось получить информацию о сервере');
    }
    
    return data.server;
  } catch (err) {
    console.error('Ошибка получения информации о сервере:', err);
    throw err;
  }
}

/**
 * Проверить доступность сервера
 */
export async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE_URL}/info`, {
      method: 'GET',
      signal: AbortSignal.timeout(5000)
    });
    return response.ok;
  } catch (err) {
    return false;
  }
}

/**
 * Получить список директорий, разрешённых сервером (config.json)
 */
export async function fetchAllowedDirs(): Promise<AllowedDir[]> {
  const response = await fetch(`${API_BASE_URL}/dirs`);
  if (!response.ok) {
    throw new Error('Не удалось получить список директорий');
  }
  const data = await response.json();
  if (!data.success) {
    throw new Error(data.error || 'Не удалось получить список директорий');
  }
  return data.directories as AllowedDir[];
}
