import { errorText, useT, useLocale } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Download,
  File,
  FileImage,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Link,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { BookmarkFolderIcon } from "@/components/files/BookmarkFolderIcon";
import { BookmarkMenu } from "@/components/files/BookmarkMenu";
import { BookmarkStar } from "@/components/files/BookmarkStar";
import { commandButtonClass, iconButtonClass } from "@/components/files/buttonClasses";
import { getDeviceBySerial, isOnlineDevice } from "@/lib/device";
import {
  fileBookmarkMap,
  type BookmarkColor,
  type FileBookmark,
} from "@/lib/fileBookmarks";
import {
  buildDeviceBreadcrumbs,
  createDeviceFileManagerState,
  deviceFileManagerReducer,
  deviceTransferSummary,
  deviceFileTypeLabel,
  formatDeviceFileSize,
  formatDeviceModifiedAt,
  hasLoadedDeviceDirectory,
  invalidateDeviceOperationContext,
  isDeviceDirectoryViewLoading,
  isDeviceOperationContextCurrent,
  isDeviceTransferBusy,
  isUnavailableStartDirectoryError,
  localFileName,
  projectDeviceFiles,
  updateDeviceOperationContext,
  type DeviceOperationContext,
  type DeviceTransferBatch,
} from "@/lib/deviceFiles";
import {
  createDeviceDirectory,
  downloadDeviceFile,
  isTauriRuntime,
  listDeviceDirectory,
  onDragDrop,
  pickDeviceDownloadPath,
  pickDeviceUploadFiles,
  previewDeviceImage,
  revealFile,
  uploadDeviceFile,
  writeHostClipboardText,
  type DeviceFileEntry,
} from "@/lib/tauri";
import { useDeviceStore } from "@/store/device";
import { useFileBookmarkStore } from "@/store/fileBookmarks";
import { useFeedbackStore } from "@/store/feedback";
import { cn } from "@/lib/utils";
import { requireSettings, useSettingsStore } from "@/store/settings";
import type { FilePreferences, SortDirection } from "@/lib/settings";
import {
  SortPreferences,
  setSortBy,
  setSortDirection,
} from "@/components/settings/SortPreferences";
import { useUiStore } from "@/store/ui";

type FileSortBy = FilePreferences["sortBy"];

interface LoadDirectoryOptions {
  // Open the default directory when this start directory is missing or
  // unreadable. Only automatic start-directory loads pass it.
  fallbackToDefault?: boolean;
  // Keep the fallback notice through the default-directory load it explains.
  keepStartFallback?: boolean;
}

interface DeviceFileManagerProps {
  active?: boolean;
}

export function DeviceFileManager({ active = true }: DeviceFileManagerProps) {
  const t = useT();
  const preferences = useSettingsStore((state) => state.preferences.files);
  const settingsAvailable = useSettingsStore((state) => state.available);
  const settingsError = useSettingsStore((state) => state.error);
  const devices = useDeviceStore((state) => state.devices);
  const selectedDevice = useDeviceStore((state) => state.selectedDevice);
  const showToast = useFeedbackStore((state) => state.showToast);
  const bookmarks = useFileBookmarkStore((state) => state.bookmarks);
  const bookmarkByPath = useMemo(() => fileBookmarkMap(bookmarks), [bookmarks]);
  const device = getDeviceBySerial(devices, selectedDevice);
  const onlineSerial = device && isOnlineDevice(device) ? device.serial : null;
  const operationContextRef = useRef<DeviceOperationContext>({
    serial: onlineSerial,
    revision: 0,
  });

  const [state, dispatch] = useReducer(
    deviceFileManagerReducer,
    onlineSerial,
    createDeviceFileManagerState,
  );
  const [dragActive, setDragActive] = useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState<AppErrorPayload | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const listRequestRef = useRef(0);
  const previewRequestRef = useRef(0);
  const operationBusyRef = useRef(false);
  const activeRef = useRef(active);

  activeRef.current = active;

  const contextMatches = state.serial === onlineSerial;
  const visiblePath = contextMatches ? state.path : "";
  const visibleEntries = useMemo(() => contextMatches ? projectDeviceFiles(state.entries, preferences) : [], [contextMatches, state.entries, preferences]);
  const visibleTransfer = contextMatches ? state.transfer : null;
  const selectedEntry = useMemo(
    () =>
      contextMatches
        ? visibleEntries.find((entry) => entry.path === state.selectedPath) ?? null
        : null,
    [contextMatches, visibleEntries, state.selectedPath],
  );
  const breadcrumbs = useMemo(() => buildDeviceBreadcrumbs(visiblePath), [visiblePath]);
  const selectedBookmark =
    selectedEntry?.kind === "directory" ? bookmarkByPath.get(selectedEntry.path) ?? null : null;
  const handleSortColumn = useCallback(
    (column: FileSortBy) => {
      if (preferences.sortBy === column) {
        setSortDirection("files", preferences.sortDirection === "asc" ? "desc" : "asc");
        return;
      }
      setSortBy("files", column);
    },
    [preferences.sortBy, preferences.sortDirection],
  );
  const transferBusy = isDeviceTransferBusy(visibleTransfer);
  const contextReady = Boolean(onlineSerial && contextMatches && visiblePath);
  const directoryLoaded = hasLoadedDeviceDirectory(state, onlineSerial);
  const directoryLoading = isDeviceDirectoryViewLoading(state, onlineSerial);
  const controlsDisabled =
    !contextReady || operationBusy || transferBusy || folderBusy || state.listLoading;

  useLayoutEffect(() => {
    operationContextRef.current = updateDeviceOperationContext(
      operationContextRef.current,
      onlineSerial,
    );
    operationBusyRef.current = false;
    setOperationBusy(false);
    setFolderBusy(false);
    return () => {
      operationContextRef.current = invalidateDeviceOperationContext(
        operationContextRef.current,
      );
      operationBusyRef.current = false;
    };
  }, [onlineSerial]);

  const loadDirectory = useCallback(
    (serial: string, path: string | null, options: LoadDirectoryOptions = {}) => {
      async function load(target: string | null, loadOptions: LoadDirectoryOptions): Promise<void> {
        const requestId = ++listRequestRef.current;
        if (target !== null) dispatch({ type: "set-path-draft", value: target });
        dispatch({
          type: "list-start",
          serial,
          requestId,
          keepStartFallback: loadOptions.keepStartFallback,
        });
        try {
          const listing = await listDeviceDirectory(serial, target);
          if (!activeRef.current || requestId !== listRequestRef.current) {
            return;
          }
          dispatch({ type: "list-success", serial, requestId, listing });
        } catch (error) {
          // A stale request must not fall back either, or a quick device switch
          // would open the default directory on the device that replaced it.
          if (!activeRef.current || requestId !== listRequestRef.current) {
            return;
          }
          const failure = toAppError(error);
          if (loadOptions.fallbackToDefault && target !== null && isUnavailableStartDirectoryError(failure)) {
            dispatch({ type: "start-fallback", serial, requestId, path: target, error: failure });
            await load(null, { keepStartFallback: true });
            return;
          }
          // The list renders this error inline with retry actions; no toast.
          dispatch({ type: "list-error", serial, requestId, error: failure });
        }
      }

      return load(path, options);
    },
    [],
  );

  const loadStartDirectory = useCallback((serial: string) => {
    try {
      const startDirectory = requireSettings().files.startDirectory;
      // A null start directory is already the default, so nothing to fall back to.
      void loadDirectory(serial, startDirectory, { fallbackToDefault: startDirectory !== null });
    } catch (error) {
      const requestId = ++listRequestRef.current;
      dispatch({ type: "list-start", serial, requestId });
      dispatch({ type: "list-error", serial, requestId, error: toAppError(error) });
    }
  }, [loadDirectory]);

  useLayoutEffect(() => {
    if (contextMatches && state.selectedPath && !visibleEntries.some((entry) => entry.path === state.selectedPath)) {
      previewRequestRef.current += 1;
      dispatch({ type: "select", path: null });
    }
  }, [contextMatches, visibleEntries, state.selectedPath]);

  const loadPreview = useCallback(async (serial: string, entry: DeviceFileEntry) => {
    const requestId = ++previewRequestRef.current;
    dispatch({ type: "preview-start", serial, requestId, path: entry.path });
    try {
      const data = await previewDeviceImage(serial, entry.path);
      dispatch({ type: "preview-success", serial, requestId, path: entry.path, data });
    } catch (error) {
      dispatch({
        type: "preview-error",
        serial,
        requestId,
        path: entry.path,
        error: toAppError(error),
      });
    }
  }, []);

  useEffect(() => {
    listRequestRef.current += 1;
    previewRequestRef.current += 1;

    if (!active || !isTauriRuntime()) {
      setDragActive(false);
      return;
    }

    dispatch({ type: "reset", serial: onlineSerial });
    setDragActive(false);
    setFolderDialogOpen(false);
    setFolderName("");
    setFolderError(null);
    if (onlineSerial) {
      loadStartDirectory(onlineSerial);
    }
  }, [active, loadStartDirectory, onlineSerial]);

  const startUpload = useCallback(
    async (paths: string[], capturedContext?: DeviceOperationContext) => {
      const operationContext = capturedContext ?? operationContextRef.current;
      const serial = operationContext.serial;
      const remoteDir = state.path;
      if (
        !serial ||
        !isDeviceOperationContextCurrent(operationContextRef.current, operationContext) ||
        state.serial !== serial ||
        !remoteDir ||
        paths.length === 0 ||
        folderDialogOpen ||
        folderBusy ||
        state.listLoading
      ) {
        return;
      }
      if (operationBusyRef.current) {
        showToast("error", (t) => (t.files.deviceFileManager.aFileTransferIsAlreadyRunning));
        return;
      }

      operationBusyRef.current = true;
      setOperationBusy(true);
      dispatch({
        type: "transfer-start",
        serial,
        kind: "upload",
        items: paths.map((path) => ({ sourcePath: path, name: localFileName(path) })),
      });

      let successCount = 0;
      let failureCount = 0;
      try {
        for (let index = 0; index < paths.length; index += 1) {
          if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
            break;
          }
          dispatch({ type: "transfer-item-active", serial, index });
          try {
            const result = await uploadDeviceFile(serial, paths[index], remoteDir);
            if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
              break;
            }
            successCount += 1;
            dispatch({
              type: "transfer-item-success",
              serial,
              index,
              resultName: result.name,
              targetPath: result.remote_path,
            });
          } catch (error) {
            if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
              break;
            }
            failureCount += 1;
            dispatch({
              type: "transfer-item-error",
              serial,
              index,
              error: toAppError(error),
            });
          }
        }
        if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          return;
        }
        dispatch({ type: "transfer-finish", serial });
        await loadDirectory(serial, remoteDir);
        if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          return;
        }
        showToast(
          failureCount === 0 ? "success" : "error",
          (t) => (failureCount === 0
            ? t.files.deviceFileManager.uploadedFiles({ count: successCount })
            : t.files.deviceFileManager.uploadCompleteSucceededFailed({ succeeded: successCount, failed: failureCount })),
        );
      } finally {
        if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          operationBusyRef.current = false;
          setOperationBusy(false);
        }
      }
    },
    [
      folderBusy,
      folderDialogOpen,
      loadDirectory,
      showToast,
      state.listLoading,
      state.path,
      state.serial,
    ],
  );

  const dragDropEnabled =
    active &&
    Boolean(onlineSerial) &&
    state.serial === onlineSerial &&
    Boolean(state.path) &&
    !folderDialogOpen &&
    !folderBusy &&
    !state.listLoading;
  const dragDropContextRef = useRef({ enabled: dragDropEnabled, startUpload });
  dragDropContextRef.current = { enabled: dragDropEnabled, startUpload };

  useEffect(() => {
    if (!dragDropEnabled) {
      setDragActive(false);
    }
  }, [dragDropEnabled]);

  useEffect(() => {
    if (!active || !isTauriRuntime()) {
      setDragActive(false);
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;
    onDragDrop((event) => {
      if (disposed) {
        return;
      }
      if (event.type === "leave" || event.type === "drop") {
        setDragActive(false);
      }
      const dragDropContext = dragDropContextRef.current;
      if (!dragDropContext.enabled || operationBusyRef.current) {
        return;
      }
      if (event.type === "enter") {
        setDragActive(event.paths.length > 0);
      } else if (event.type === "drop") {
        void dragDropContext.startUpload(event.paths);
      }
    })
      .then((cleanup) => {
        if (disposed) {
          cleanup();
        } else {
          unlisten = cleanup;
        }
      })
      .catch((error) => {
        if (!disposed && activeRef.current) {
          showToast("error", (t) => (t.files.deviceFileManager.couldNotStartDropListener({ detail: errorText(error, t) })));
        }
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [active, showToast]);

  async function handlePickUpload() {
    const operationContext = operationContextRef.current;
    try {
      const paths = await pickDeviceUploadFiles();
      if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        return;
      }
      await startUpload(paths, operationContext);
    } catch (error) {
      if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        showToast("error", (t) => (t.files.deviceFileManager.couldNotChooseUploadFiles({ detail: errorText(error, t) })));
      }
    }
  }

  async function handleDownload(entry: DeviceFileEntry) {
    const operationContext = operationContextRef.current;
    const serial = operationContext.serial;
    if (
      !serial ||
      !isDeviceOperationContextCurrent(operationContextRef.current, operationContext) ||
      state.serial !== serial ||
      entry.kind !== "file"
    ) {
      return;
    }
    if (operationBusyRef.current) {
      showToast("error", (t) => (t.files.deviceFileManager.aFileTransferIsAlreadyRunning));
      return;
    }

    try {
      const localPath = await pickDeviceDownloadPath(entry.name);
      if (!localPath) {
        return;
      }
      if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        return;
      }
      if (operationBusyRef.current) {
        showToast("error", (t) => (t.files.deviceFileManager.aFileTransferIsAlreadyRunning));
        return;
      }

      operationBusyRef.current = true;
      setOperationBusy(true);
      dispatch({
        type: "transfer-start",
        serial,
        kind: "download",
        items: [{ sourcePath: entry.path, name: entry.name }],
      });
      dispatch({ type: "transfer-item-active", serial, index: 0 });
      try {
        const result = await downloadDeviceFile(serial, entry.path, localPath);
        if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          return;
        }
        dispatch({
          type: "transfer-item-success",
          serial,
          index: 0,
          resultName: result.name,
          targetPath: result.local_path ?? localPath,
        });
        showToast("success", (t) => (t.files.deviceFileManager.fileSavedTo({ path: result.local_path ?? localPath })));
      } catch (error) {
        if (!isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          return;
        }
        const message = toAppError(error);
        dispatch({ type: "transfer-item-error", serial, index: 0, error: message });
        showToast("error", (t) => (t.files.deviceFileManager.couldNotDownloadFile({ detail: errorText(message, t) })));
      } finally {
        if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
          dispatch({ type: "transfer-finish", serial });
          operationBusyRef.current = false;
          setOperationBusy(false);
        }
      }
    } catch (error) {
      if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        showToast("error", (t) => (t.files.deviceFileManager.couldNotChooseSaveLocation({ detail: errorText(error, t) })));
      }
    }
  }

  function handleSelectEntry(entry: DeviceFileEntry) {
    if (entry.path === state.selectedPath) {
      return;
    }
    dispatch({ type: "select", path: entry.path });
    if (onlineSerial && entry.kind === "file" && entry.previewable) {
      void loadPreview(onlineSerial, entry);
    }
  }

  async function handleCopyPath(path: string) {
    if (!path) {
      return;
    }
    try {
      await writeHostClipboardText(path);
      showToast("success", (t) => (t.files.deviceFileManager.pathCopied));
    } catch (error) {
      showToast("error", (t) => (t.files.deviceFileManager.couldNotCopyPath({ detail: errorText(error, t) })));
    }
  }

  async function handleCreateDirectory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const operationContext = operationContextRef.current;
    const serial = operationContext.serial;
    const parentPath = state.path;
    const name = folderName.trim();
    if (
      !serial ||
      !isDeviceOperationContextCurrent(operationContextRef.current, operationContext) ||
      state.serial !== serial ||
      !parentPath ||
      !name ||
      folderBusy ||
      operationBusyRef.current ||
      state.listLoading
    ) {
      return;
    }

    operationBusyRef.current = true;
    setFolderBusy(true);
    setFolderError(null);
    try {
      await createDeviceDirectory(serial, parentPath, name);
      if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        setFolderDialogOpen(false);
        setFolderName("");
        showToast("success", (t) => (t.files.deviceFileManager.createdDirectory({ path: name })));
        await loadDirectory(serial, parentPath);
      }
    } catch (error) {
      const message = toAppError(error);
      if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        setFolderError(message);
        showToast("error", (t) => (t.files.deviceFileManager.couldNotCreateDirectory({ detail: errorText(message, t) })));
      }
    } finally {
      if (isDeviceOperationContextCurrent(operationContextRef.current, operationContext)) {
        operationBusyRef.current = false;
        setFolderBusy(false);
      }
    }
  }

  async function handleReveal(path: string) {
    try {
      await revealFile(path);
    } catch (error) {
      showToast("error", (t) => (t.files.deviceFileManager.couldNotRevealFile({ detail: errorText(error, t) })));
    }
  }

  function handlePathSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (onlineSerial && state.serial === onlineSerial && state.pathDraft) {
      void loadDirectory(onlineSerial, state.pathDraft);
    }
  }

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex h-[43px] shrink-0 items-center gap-2 border-b border-rule bg-surface px-3">
        <button
          type="button"
          onClick={() => onlineSerial && loadStartDirectory(onlineSerial)}
          disabled={!settingsAvailable || !onlineSerial || operationBusy || transferBusy || folderBusy}
          className={iconButtonClass}
          title={t.files.deviceFileManager.goToStartDirectory}
        >
          <Home className="h-4 w-4" />
        </button>
        <BookmarkMenu
          currentPath={visiblePath || null}
          navigationDisabled={!onlineSerial || operationBusy || transferBusy || folderBusy}
          onNavigate={(path) => onlineSerial && void loadDirectory(onlineSerial, path)}
        />
        <button
          type="button"
          onClick={() => onlineSerial && state.parent && void loadDirectory(onlineSerial, state.parent)}
          disabled={controlsDisabled || !state.parent}
          className={iconButtonClass}
          title={t.files.deviceFileManager.goToParentDirectory}
        >
          <ArrowUp className="h-4 w-4" />
        </button>

        <form onSubmit={handlePathSubmit} className="flex min-w-0 flex-1 items-center gap-1">
          <input
            value={contextMatches ? state.pathDraft : ""}
            onChange={(event) => dispatch({ type: "set-path-draft", value: event.target.value })}
            disabled={!onlineSerial || operationBusy || transferBusy || folderBusy}
            placeholder={onlineSerial ? t.files.deviceFileManager.absoluteDevicePath : t.files.deviceFileManager.connectADeviceToBrowseFiles}
            aria-label={t.files.deviceFileManager.absoluteDevicePath}
            className="h-8 min-w-0 flex-1 border border-rule bg-paper px-3 font-data text-[11.5px] text-ink outline-none placeholder:text-ink3 disabled:cursor-not-allowed disabled:opacity-60"
          />
          <BookmarkStar variant="toolbar" path={visiblePath || null} />
          <button
            type="button"
            onClick={() => void handleCopyPath(visiblePath)}
            disabled={!visiblePath}
            className={iconButtonClass}
            title={t.files.deviceFileManager.copyCurrentPath}
          >
            <Copy className="h-4 w-4" />
          </button>
          <button
            type="submit"
            disabled={
              !onlineSerial ||
              state.serial !== onlineSerial ||
              !state.pathDraft ||
              operationBusy ||
              transferBusy ||
              folderBusy
            }
            className={iconButtonClass}
            title={t.files.deviceFileManager.goToPath}
          >
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <button
          type="button"
          onClick={() => onlineSerial && state.path && void loadDirectory(onlineSerial, state.path)}
          disabled={controlsDisabled || state.listLoading}
          className={iconButtonClass}
          title={t.files.deviceFileManager.refreshDirectory}
        >
          <RefreshCw className={cn("h-4 w-4", state.listLoading && "animate-spin")} />
        </button>
      </div>

      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-dashed border-rule bg-surface2 px-3 py-1">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto font-data text-[10.5px]">
          {breadcrumbs.length > 0 ? (
            breadcrumbs.map((breadcrumb, index) => (
              <div key={breadcrumb.path} className="flex shrink-0 items-center gap-1">
                {index > 0 && <ChevronRight className="h-3.5 w-3.5 text-ink3" />}
                <button
                  type="button"
                  onClick={() => onlineSerial && void loadDirectory(onlineSerial, breadcrumb.path)}
                  disabled={
                    operationBusy || transferBusy || folderBusy || breadcrumb.path === visiblePath
                  }
                  className="px-1 py-0.5 text-ink2 hover:bg-hover hover:text-ink disabled:text-ink"
                >
                  {breadcrumb.label}
                </button>
              </div>
            ))
          ) : (
            <span className="text-ink3">{t.files.deviceFileManager.deviceFiles}</span>
          )}
        </div>
        <SortPreferences section="files" showSettings />
        <button
          type="button"
          onClick={() => {
            setFolderDialogOpen(true);
            setFolderName("");
            setFolderError(null);
          }}
          disabled={controlsDisabled}
          className={commandButtonClass}
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span className="hidden min-[1040px]:inline">{t.files.deviceFileManager.newDirectory}</span>
        </button>
        <button
          type="button"
          onClick={() => void handlePickUpload()}
          disabled={controlsDisabled}
          className="inline-flex h-7 items-center gap-1.5 border border-ink bg-ink px-2 font-data text-[10.5px] font-medium text-onink hover:bg-ink2 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden min-[1040px]:inline">{t.files.deviceFileManager.uploadFiles}</span>
        </button>
      </div>

      {settingsError && <div role="alert" className="flex items-center gap-2 border-b border-err bg-err-band px-3 py-2 text-xs text-err">
        <span className="min-w-0 flex-1 break-words">{errorText(settingsError, t)}</span>
        <button type="button" className="shrink-0 border border-rule px-2 py-1" onClick={() => useUiStore.getState().openSettings("files")}>{t.files.deviceFileManager.settings}</button>
      </div>}
      {contextMatches && state.startFallback && (
        <div
          role="status"
          title={errorText(state.startFallback.error, t)}
          className="flex shrink-0 items-center gap-2 border-b border-warn bg-warn-band px-3 py-2 text-xs text-warn"
        >
          <TriangleAlert className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">
            {t.files.deviceFileManager.startDirectoryFallback({ path: state.startFallback.path })}
          </span>
          <button
            type="button"
            className="shrink-0 border border-rule px-2 py-1 text-ink"
            onClick={() => useUiStore.getState().openSettings("files")}
          >
            {t.files.deviceFileManager.settings}
          </button>
        </div>
      )}
      {contextMatches && state.listError && onlineSerial && <div className="flex shrink-0 gap-2 border-b border-rule px-3 py-2 text-xs">
        <button type="button" disabled={state.listLoading || operationBusy || transferBusy || folderBusy}
          className={commandButtonClass} onClick={() => state.pathDraft ? void loadDirectory(onlineSerial, state.pathDraft) : loadStartDirectory(onlineSerial)}><RefreshCw className="h-3.5 w-3.5" />{t.common.retry}</button>
        <button type="button" disabled={state.listLoading || operationBusy || transferBusy || folderBusy}
          className={commandButtonClass} onClick={() => void loadDirectory(onlineSerial, null)}><Download className="h-3.5 w-3.5" />{t.files.deviceFileManager.openDownloadsFolder}</button>
      </div>}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,7fr)_minmax(260px,3fr)]">
        <DeviceFileList
          directoryPath={visiblePath}
          entries={visibleEntries}
          hasHiddenEntries={contextMatches && state.entries.length > 0 && visibleEntries.length === 0}
          sortKey={`${preferences.sortBy}:${preferences.sortDirection}:${preferences.directoriesFirst}:${preferences.showHidden}`}
          sortBy={preferences.sortBy}
          sortDirection={preferences.sortDirection}
          sortDisabled={!settingsAvailable}
          onSortColumn={handleSortColumn}
          selectedPath={contextMatches ? state.selectedPath : null}
          bookmarkByPath={bookmarkByPath}
          loading={directoryLoading}
          loaded={directoryLoaded}
          error={contextMatches ? state.listError : null}
          online={Boolean(onlineSerial)}
          disabled={operationBusy || transferBusy || folderBusy || state.listLoading}
          dragActive={dragActive && dragDropEnabled}
          onSelect={handleSelectEntry}
          onOpenDirectory={(entry) => onlineSerial && void loadDirectory(onlineSerial, entry.path)}
        />
        <aside className="flex min-h-0 flex-col border-l border-rule bg-surface2">
          <DeviceFileDetails
            entry={selectedEntry}
            bookmark={selectedBookmark}
            preview={state.preview}
            disabled={controlsDisabled}
            onCopyPath={handleCopyPath}
            onDownload={handleDownload}
            onOpenDirectory={(entry) => onlineSerial && void loadDirectory(onlineSerial, entry.path)}
          />
          <TransferPanel transfer={visibleTransfer} onReveal={handleReveal} />
        </aside>
      </div>

      {folderDialogOpen && contextMatches && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <form
            onSubmit={(event) => void handleCreateDirectory(event)}
            className="w-full max-w-sm border border-rule bg-paper p-0 text-ink shadow-[3px_3px_0_var(--color-hard-shadow)]"
          >
            <div className="flex h-10 items-center justify-between gap-3 border-b border-rule bg-surface px-3">
              <h2 className="text-sm font-semibold text-ink">{t.files.deviceFileManager.newDirectory}</h2>
              <button
                type="button"
                onClick={() => setFolderDialogOpen(false)}
                disabled={folderBusy}
                className={iconButtonClass}
                title={t.common.close}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-3">
              <div className="break-all font-data text-[10.5px] text-ink3">{state.path}</div>
              <input
                autoFocus
                value={folderName}
                onChange={(event) => {
                  setFolderName(event.target.value);
                  setFolderError(null);
                }}
                disabled={folderBusy || operationBusy || transferBusy}
                placeholder={t.files.deviceFileManager.directoryName}
                aria-label={t.files.deviceFileManager.newDirectoryName}
                className="mt-3 h-8 w-full border border-rule bg-paper px-3 text-xs text-ink outline-none placeholder:text-ink3 disabled:opacity-60"
              />
              <div className="mt-2 min-h-5 text-xs text-err">{folderError ? errorText(folderError, t) : ""}</div>
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setFolderDialogOpen(false)}
                  disabled={folderBusy}
                  className={commandButtonClass}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={
                    !folderName.trim() ||
                    folderBusy ||
                    operationBusy ||
                    transferBusy ||
                    state.listLoading
                  }
                  className="inline-flex h-8 items-center gap-2 border border-ink bg-ink px-3 font-data text-[11px] font-medium text-onink hover:bg-ink2 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {folderBusy ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <FolderPlus className="h-4 w-4" />
                  )}
                  {t.files.deviceFileManager.create}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

interface DeviceFileListProps {
  directoryPath: string;
  entries: DeviceFileEntry[];
  hasHiddenEntries: boolean;
  sortKey: string;
  sortBy: FileSortBy;
  sortDirection: SortDirection;
  sortDisabled: boolean;
  onSortColumn: (column: FileSortBy) => void;
  selectedPath: string | null;
  bookmarkByPath: ReadonlyMap<string, FileBookmark>;
  loading: boolean;
  loaded: boolean;
  error: AppErrorPayload | null;
  online: boolean;
  disabled: boolean;
  dragActive: boolean;
  onSelect: (entry: DeviceFileEntry) => void;
  onOpenDirectory: (entry: DeviceFileEntry) => void;
}

function DeviceFileList({
  directoryPath,
  entries,
  hasHiddenEntries,
  sortKey,
  sortBy,
  sortDirection,
  sortDisabled,
  onSortColumn,
  selectedPath,
  bookmarkByPath,
  loading,
  loaded,
  error,
  online,
  disabled,
  dragActive,
  onSelect,
  onOpenDirectory,
}: DeviceFileListProps) {
  const t = useT();
  const locale = useLocale();
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: entries.length,
    getItemKey: (index) => entries[index].path,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 38,
    overscan: 10,
  });

  useLayoutEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [directoryPath, sortKey]);

  return (
    <div className={cn("relative flex min-h-0 flex-col bg-log-bg/45", dragActive && "bg-hover")}>
      <div className="grid h-8 shrink-0 grid-cols-[minmax(140px,1fr)_64px_72px_116px] items-center border-b border-rule bg-surface px-3 font-data text-[10px] font-medium text-ink3">
        <DeviceFileSortHeader
          column="name"
          label={t.files.deviceFileManager.name}
          sortBy={sortBy}
          sortDirection={sortDirection}
          disabled={sortDisabled}
          onSort={onSortColumn}
        />
        <span>{t.files.deviceFileManager.type}</span>
        <DeviceFileSortHeader
          column="size"
          label={t.files.deviceFileManager.size}
          align="right"
          sortBy={sortBy}
          sortDirection={sortDirection}
          disabled={sortDisabled}
          onSort={onSortColumn}
        />
        <DeviceFileSortHeader
          column="modifiedAt"
          label={t.files.deviceFileManager.modified}
          align="right"
          sortBy={sortBy}
          sortDirection={sortDirection}
          disabled={sortDisabled}
          onSort={onSortColumn}
        />
      </div>
      {error && (
        <div className="border-b border-err bg-err-band px-3 py-2 text-xs text-err">
          {error ? errorText(error, t) : ""}
        </div>
      )}
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const entry = entries[virtualRow.index];
            const selected = entry.path === selectedPath;
            return (
              <button
                key={entry.path}
                type="button"
                aria-selected={selected}
                onClick={() => onSelect(entry)}
                onDoubleClick={() => entry.kind === "directory" && onOpenDirectory(entry)}
                disabled={disabled}
                title={entry.path}
                className={cn(
                  "absolute left-0 top-0 grid w-full grid-cols-[minmax(140px,1fr)_64px_72px_116px] items-center border-b border-dashed border-rule2 px-3 text-left text-[11.5px] hover:bg-hover disabled:cursor-not-allowed",
                  selected && "bg-hover before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:bg-note",
                )}
                style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <DeviceEntryIcon
                    entry={entry}
                    bookmarkColor={
                      entry.kind === "directory" ? bookmarkByPath.get(entry.path)?.color ?? null : null
                    }
                  />
                  <span className="truncate font-medium text-ink">{entry.name}</span>
                </span>
                <span className="truncate text-ink3">{deviceFileTypeLabel(entry, t)}</span>
                <span className="text-right font-data text-ink2">
                  {entry.kind === "directory" ? "-" : formatDeviceFileSize(entry.size)}
                </span>
                <span className="text-right font-data text-ink3">
                  {formatDeviceModifiedAt(entry.modified_at, locale)}
                </span>
              </button>
            );
          })}
        </div>

        {!online && (
          <CenteredState icon={<FolderOpen className="h-8 w-8" />} text={t.files.deviceFileManager.selectAnOnlineDeviceFirst} />
        )}
        {online && loaded && !loading && entries.length === 0 && !error && (
          <CenteredState icon={<Folder className="h-8 w-8" />} text={hasHiddenEntries ? t.files.deviceFileManager.noFilesToDisplay : t.files.deviceFileManager.thisDirectoryIsEmpty} />
        )}
        {loading && entries.length === 0 && (
          <CenteredState
            icon={<LoaderCircle className="h-8 w-8 animate-spin" />}
            text={t.files.deviceFileManager.readingDeviceDirectory}
          />
        )}
      </div>
      {dragActive && (
        <div className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center border-2 border-dashed border-note bg-paper/95 text-sm font-medium text-note">
          {t.files.deviceFileManager.dropToUploadToThisDirectory}
        </div>
      )}
    </div>
  );
}

function DeviceFileSortHeader({
  column,
  label,
  align = "left",
  sortBy,
  sortDirection,
  disabled,
  onSort,
}: {
  column: FileSortBy;
  label: string;
  align?: "left" | "right";
  sortBy: FileSortBy;
  sortDirection: SortDirection;
  disabled: boolean;
  onSort: (column: FileSortBy) => void;
}) {
  const t = useT();
  const active = sortBy === column;
  const ascending = sortDirection === "asc";
  const actionLabel = active
    ? t.settings.sort.action({
        label,
        action: ascending
          ? t.settings.sort.ascendingAction
          : t.settings.sort.descendingAction,
      })
    : t.settings.sort.by({ label });

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onSort(column)}
      title={actionLabel}
      aria-label={actionLabel}
      className={cn(
        "flex h-full min-w-0 items-center gap-1 hover:text-ink disabled:cursor-not-allowed disabled:hover:text-ink3",
        align === "right" ? "justify-end" : "justify-start",
        active && "text-ink",
      )}
    >
      <span className="truncate">{label}</span>
      {active &&
        (ascending ? (
          <ArrowUp className="h-3 w-3 shrink-0" />
        ) : (
          <ArrowDown className="h-3 w-3 shrink-0" />
        ))}
    </button>
  );
}

function CenteredState({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-ink3">
      {icon}
      <span className="text-xs">{text}</span>
    </div>
  );
}

function DeviceEntryIcon({
  entry,
  bookmarkColor = null,
}: {
  entry: DeviceFileEntry;
  bookmarkColor?: BookmarkColor | null;
}) {
  if (entry.kind === "directory") {
    return <BookmarkFolderIcon color={bookmarkColor} className="h-4 w-4 shrink-0" />;
  }
  if (entry.kind === "symlink") {
    return <Link className="h-4 w-4 shrink-0 text-ink3" />;
  }
  if (entry.previewable) {
    return <FileImage className="h-4 w-4 shrink-0 text-ok" />;
  }
  return <File className="h-4 w-4 shrink-0 text-ink3" />;
}

interface DeviceFileDetailsProps {
  entry: DeviceFileEntry | null;
  bookmark: FileBookmark | null;
  preview: {
    loading: boolean;
    data: { data_url: string } | null;
    error: AppErrorPayload | null;
  };
  disabled: boolean;
  onCopyPath: (path: string) => Promise<void>;
  onDownload: (entry: DeviceFileEntry) => Promise<void>;
  onOpenDirectory: (entry: DeviceFileEntry) => void;
}

function DeviceFileDetails({
  entry,
  bookmark,
  preview,
  disabled,
  onCopyPath,
  onDownload,
  onOpenDirectory,
}: DeviceFileDetailsProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
      {!entry ? (
        <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-2 text-ink3">
          <File className="h-6 w-6" />
          <strong className="text-sm font-semibold text-ink">{t.files.deviceFileManager.noItemSelected}</strong>
          <span className="text-xs">{t.files.deviceFileManager.selectAFileOrDirectoryOnTheLeft}</span>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 items-start gap-2">
            <DeviceEntryIcon entry={entry} bookmarkColor={bookmark?.color ?? null} />
            <div className="min-w-0 flex-1">
              <h2 className="break-all text-sm font-semibold text-ink">{entry.name}</h2>
              <div className="mt-1 font-data text-[10.5px] text-ink3">{deviceFileTypeLabel(entry, t)}</div>
            </div>
          </div>

          <div className="mt-3 flex min-h-40 flex-1 items-center justify-center overflow-hidden border-y border-dashed border-rule py-3">
            {preview.loading ? (
              <LoaderCircle className="h-7 w-7 animate-spin text-ink3" />
            ) : preview.data ? (
              <img
                src={preview.data.data_url}
                alt={entry.name}
                className="max-h-full max-w-full object-contain"
              />
            ) : entry.kind === "directory" ? (
              <BookmarkFolderIcon color={bookmark?.color ?? null} className="h-14 w-14" />
            ) : entry.previewable ? (
              <div className="px-4 text-center text-xs text-ink3">
                {preview.error ? errorText(preview.error, t) : t.files.deviceFileManager.imagePreviewUnavailable}
              </div>
            ) : (
              <File className="h-14 w-14 text-ink3" />
            )}
          </div>

          <dl className="mt-3 grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-2 font-data text-[10.5px]">
            <dt className="text-ink3">{t.files.deviceFileManager.size}</dt>
            <dd className="m-0 text-ink">{entry.kind === "directory" ? "-" : formatDeviceFileSize(entry.size)}</dd>
            <dt className="text-ink3">{t.files.deviceFileManager.modified}</dt>
            <dd className="m-0 text-ink">{formatDeviceModifiedAt(entry.modified_at, locale)}</dd>
            <dt className="text-ink3">{t.files.deviceFileManager.path}</dt>
            <dd className="m-0 break-all text-ink2">{entry.path}</dd>
          </dl>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void onCopyPath(entry.path)}
              className={commandButtonClass}
            >
              <Copy className="h-4 w-4" />
              {t.files.deviceFileManager.copyPath}
            </button>
            {entry.kind === "directory" ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenDirectory(entry)}
                  disabled={disabled}
                  className={commandButtonClass}
                >
                  <FolderOpen className="h-4 w-4" />
                  {t.files.deviceFileManager.openDirectory}
                </button>
                <BookmarkStar variant="details" path={entry.path} />
              </>
            ) : entry.kind === "file" ? (
              <button
                type="button"
                onClick={() => void onDownload(entry)}
                disabled={disabled}
                className="inline-flex h-8 items-center gap-2 border border-ink bg-ink px-3 font-data text-[11px] font-medium text-onink hover:bg-ink2 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-4 w-4" />
                {t.files.deviceFileManager.downloadToComputer}
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

function TransferPanel({
  transfer,
  onReveal,
}: {
  transfer: DeviceTransferBatch | null;
  onReveal: (path: string) => Promise<void>;
}) {
  const t = useT();
  return (
    <div className="flex max-h-56 min-h-32 flex-col border-t border-rule">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-rule bg-surface px-3 text-xs font-medium">
        <span className="text-ink">{t.files.deviceFileManager.recentTransfer}</span>
        {transfer && (
          <span className="font-data text-[10px] text-ink3">{deviceTransferSummary(transfer, t)}</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {!transfer ? (
          <div className="flex h-full items-center justify-center text-xs text-ink3">
            {t.files.deviceFileManager.noTransferHistory}
          </div>
        ) : (
          transfer.items.map((item, index) => (
            <div key={`${item.sourcePath}-${index}`} className="flex gap-2 border-b border-dashed border-rule2 px-3 py-2 text-xs">
              <TransferStatusIcon status={item.status} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={item.name}>
                  {item.name}
                </div>
                {item.status === "active" && (
                  <div className="mt-0.5 text-ink3">
                    {transfer.kind === "upload" ? t.files.deviceFileManager.uploading : t.files.deviceFileManager.downloading}
                  </div>
                )}
                {item.status === "success" && (
                  <div className="mt-0.5 flex items-center gap-1">
                    <span className="min-w-0 flex-1 truncate font-data text-ink3" title={item.targetPath}>
                      {item.targetPath}
                    </span>
                    {transfer.kind === "download" && (
                      <button
                        type="button"
                        onClick={() => void onReveal(item.targetPath)}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center border border-rule text-ink3 hover:bg-hover hover:text-ink"
                        title={t.files.deviceFileManager.revealInFileManager}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
                {item.status === "error" && (
                  <div className="mt-0.5 break-words text-err">{errorText(item.error, t)}</div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function TransferStatusIcon({ status }: { status: DeviceTransferBatch["items"][number]["status"] }) {
  switch (status) {
    case "pending":
      return <span className="mt-1 h-3.5 w-3.5 shrink-0 border border-rule" />;
    case "active":
      return <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-note" />;
    case "success":
      return <Check className="mt-0.5 h-4 w-4 shrink-0 text-ok" />;
    case "error":
      return <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-err" />;
  }
}
