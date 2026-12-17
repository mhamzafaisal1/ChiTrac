const { isRunning, isPaused, isFault } = require("../../utils/machineStatus");
/*** Utilites API controller */

/** MODULE REQUIRES */
const express = require("express");
const config = require("../../modules/config");
const router = express.Router();
const os = require("os");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");
const { DateTime, Duration, Interval } = require("luxon"); //For handling dates and times
const ObjectId = require("mongodb").ObjectId;
const startupDT = DateTime.now();
const bcrypt = require("bcryptjs");
const { hasPermissionLevel } = require("../../modules/permissions");
const {
  configCollectionExportFilename,
  configExportFilename,
  exportConfigCollection,
  exportConfigCollections,
} = require("../../utils/configExport");
const { REBOOT_DELAY_SECONDS, createLinuxRebootScheduler } = require("../../utils/rebootScheduler");
const { readNodeLogStorage } = require("../../utils/nodeLogStorage");

const { recordTimestamp, overlap } = require("../../utils/records");

let usbPackage = null;

try {
  usbPackage = require("usb");
} catch (error) {
  usbPackage = null;
}

const USB_MOUNT_PATH = "/media/usb";
const CHITRAC_LOGS_PATH = config.logsDir;
const DATAFEED_UNIT = config.datafeedServiceName;
const SYSTEMCTL_UNIT_NOT_FOUND_EXIT_CODE = 5;

// Turns a failed `sudo -n systemctl restart` into a message an on-site user can act on.
// Exit codes are checked before output text because they do not depend on the system language.
function describeDatafeedRestartError(error) {
  const output = `${error?.stderr || ""} ${error?.message || ""}`;

  if (error?.code === "ENOENT") {
    return "sudo is not available on this server.";
  }
  if (error?.killed) {
    return "The restart timed out. The Datafeed API may still be restarting; check again shortly.";
  }
  if (/password is required|not allowed to execute|is not in the sudoers/i.test(output)) {
    return "This server is not permitted to restart the Datafeed API (sudoers rule missing).";
  }
  if (error?.code === SYSTEMCTL_UNIT_NOT_FOUND_EXIT_CODE || /unit \S+ not found|could not be found/i.test(output)) {
    return `Datafeed service ${DATAFEED_UNIT} was not found on this server.`;
  }
  if (/job for \S+ failed/i.test(output)) {
    return "The Datafeed API failed to start. Check its service logs.";
  }
  return "Could not confirm that the Datafeed API restarted. Check the service status.";
}
const DEFAULT_CHITRAC_DATABASE_NAME = "chitrac";
const USB_MOUNT_RETRY_COUNT = 5;
const USB_MOUNT_RETRY_DELAY_MS = 1500;


module.exports = function (server) {
  return constructor(server);
};

function constructor(server) {
  const db = server.db;
  const logger = server.logger;
  const passport = server.passport;
  let mountInProgress = null;
  let backupInProgress = null;
  let datafeedRestartInProgress = false;
  const rebootScheduler = createLinuxRebootScheduler({ spawn, execFile });

  function getBearerToken(req) {
    const authHeader = req.headers["authorization"] || req.headers["Authorization"];
    if (authHeader?.startsWith("Bearer ")) {
      return authHeader.slice(7).trim();
    }
    return null;
  }

  function hasUtilitiesAccess(req) {
    if (req.authUser) {
      return req.authUser.local?.username === "root" || hasPermissionLevel(req.authUser, 0);
    }

    if (
      req.isAuthenticated?.() &&
      (req.user?.local?.username === "root" || hasPermissionLevel(req.user, 0))
    ) {
      return true;
    }

    const token = getBearerToken(req);
    if (!token || !config.jwtSecret) {
      return false;
    }

    try {
      const decoded = jwt.verify(token, config.jwtSecret);
      return decoded?.username === "root" || hasPermissionLevel(decoded, 0);
    } catch (error) {
      return false;
    }
  }

  function requireRoot(req, res, next) {
    if (hasUtilitiesAccess(req)) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: "Level 0 user permission is required"
    });
  }

  function normalizeLogCutoffDate(dateInput) {
    const cutoff = DateTime.fromISO(String(dateInput || ""), { zone: "local" }).startOf("day");

    if (!cutoff.isValid) {
      throw new Error("A valid cleanup date is required.");
    }

    return cutoff.toFormat("yyyy-MM-dd");
  }

  function getLogFilenameDate(filename) {
    const match = filename.match(/^(\d{4}-\d{2}-\d{2})_.+\.log(?:\.gz)?$/);

    if (!match) {
      return null;
    }

    const filenameDate = DateTime.fromFormat(match[1], "yyyy-MM-dd");
    return filenameDate.isValid ? match[1] : null;
  }

  async function deleteNodeLogsOnOrBefore(dateInput) {
    const cutoffDate = normalizeLogCutoffDate(dateInput);
    const directoryEntries = await fs.promises.readdir(CHITRAC_LOGS_PATH, { withFileTypes: true });
    const logFiles = directoryEntries
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        filename: entry.name,
        date: getLogFilenameDate(entry.name)
      }))
      .filter((entry) => entry.date);

    const oldestLogDate = logFiles.reduce((oldest, entry) => (
      !oldest || entry.date < oldest ? entry.date : oldest
    ), null);

    const filesToDelete = logFiles.filter((entry) => entry.date <= cutoffDate);
    const deletedFiles = [];
    const failedFiles = [];

    for (const file of filesToDelete) {
      try {
        await fs.promises.unlink(path.join(CHITRAC_LOGS_PATH, file.filename));
        deletedFiles.push(file.filename);
      } catch (error) {
        failedFiles.push({
          filename: file.filename,
          error: error.message
        });
      }
    }

    return {
      success: failedFiles.length === 0,
      logPath: CHITRAC_LOGS_PATH,
      cutoffDate,
      oldestLogDate,
      matchedLogCount: logFiles.length,
      deletedCount: deletedFiles.length,
      deletedFiles,
      failedFiles
    };
  }

  function runCommand(command, args, options = {}) {
    return new Promise((resolve, reject) => {
      execFile(command, args, { timeout: 120000, ...options }, (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          return reject(error);
        }

        resolve({ stdout, stderr });
      });
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function sizeToKilobytes(size) {
    if (typeof size !== "string") {
      return 0;
    }

    const match = size.trim().match(/^([\d.]+)\s*([KMGTPE]?)(?:i?B?)?$/i);
    if (!match) {
      return 0;
    }

    const value = Number(match[1]);
    if (!Number.isFinite(value)) {
      return 0;
    }

    const unit = match[2].toUpperCase();
    const multipliers = {
      "": 1 / 1024,
      K: 1,
      M: 1024,
      G: 1024 * 1024,
      T: 1024 * 1024 * 1024,
      P: 1024 * 1024 * 1024 * 1024,
      E: 1024 * 1024 * 1024 * 1024 * 1024
    };

    return value * (multipliers[unit] || 0);
  }

  function isUsbOrRemovableDisk(device) {
    const transport = typeof device?.tran === "string" ? device.tran.toLowerCase() : "";
    const removable = device?.rm === true || device?.rm === 1 || device?.rm === "1";
    return transport === "usb" || removable;
  }

  function isUsbMassStorageDevice(device) {
    if (device?.deviceDescriptor?.bDeviceClass === 8) {
      return true;
    }

    const interfaces = device?.configDescriptor?.interfaces;
    if (!Array.isArray(interfaces)) {
      return false;
    }

    return interfaces.some((alternateSettings) => (
      Array.isArray(alternateSettings) &&
      alternateSettings.some((descriptor) => descriptor?.bInterfaceClass === 8)
    ));
  }

  function getLargestUsbStorageCandidate(lsblkOutput) {
    const parsed = JSON.parse(lsblkOutput);
    const candidates = [];

    for (const device of parsed.blockdevices || []) {
      if (!device?.name || !isUsbOrRemovableDisk(device)) {
        continue;
      }

      const children = Array.isArray(device.children) ? device.children : [];
      const childCandidates = children
        .filter((child) => child?.name && (!child.type || child.type === "part"))
        .map((child) => ({
          ...child,
          parentName: device.name,
          parentTransport: device.tran,
          parentRemovable: device.rm
        }));

      if (childCandidates.length) {
        candidates.push(...childCandidates);
      } else {
        candidates.push({
          ...device,
          parentName: device.name,
          parentTransport: device.tran,
          parentRemovable: device.rm
        });
      }
    }

    if (!candidates.length) {
      throw new Error("No USB or removable SCSI storage device was found by lsblk.");
    }

    candidates.sort((a, b) => sizeToKilobytes(b.size) - sizeToKilobytes(a.size));
    return candidates[0];
  }

  function getDevicePath(deviceName) {
    if (!/^[a-zA-Z0-9_-]+$/.test(deviceName)) {
      throw new Error(`Unsafe block device name returned by lsblk: ${deviceName}`);
    }

    return `/dev/${deviceName}`;
  }

  function getConfiguredMongoDatabaseName() {
    if (db?.databaseName) {
      return db.databaseName;
    }

    try {
      const mongoUrl = new URL(config.mongo.connectionString);
      const databaseName = mongoUrl.pathname.replace(/^\//, "");
      return databaseName || DEFAULT_CHITRAC_DATABASE_NAME;
    } catch (error) {
      return DEFAULT_CHITRAC_DATABASE_NAME;
    }
  }

  function getConfiguredMongoUri() {
    const uri = config.mongo?.connectionString;

    if (!uri || typeof uri !== "string" || !uri.trim()) {
      throw new Error("MONGO_CONN_STRING is required to run mongodump.");
    }

    return uri.trim();
  }

  async function ensureUsbMountDirectory() {
    await fs.promises.mkdir(USB_MOUNT_PATH, { recursive: true });
  }

  async function isUsbDriveMounted() {
    if (os.platform() !== "linux") {
      return false;
    }

    try {
      await runCommand("mountpoint", ["-q", USB_MOUNT_PATH], { timeout: 10000 });
      return true;
    } catch (error) {
      return false;
    }
  }

  async function mountDriveLinux() {
    if (mountInProgress) {
      return mountInProgress;
    }

    mountInProgress = mountDriveLinuxInternal().finally(() => {
      mountInProgress = null;
    });

    return mountInProgress;
  }

  async function mountDriveLinuxInternal() {
    const platform = os.platform();

    if (platform !== "linux") {
      return {
        success: false,
        mounted: false,
        platform,
        message: `USB drive mounting is unavailable on ${platform}.`
      };
    }

    await ensureUsbMountDirectory();

    if (await isUsbDriveMounted()) {
      return {
        success: true,
        mounted: true,
        mountPath: USB_MOUNT_PATH,
        message: `A drive is already mounted at ${USB_MOUNT_PATH}.`
      };
    }

    const { stdout } = await runCommand("lsblk", [
      "-A",
      "-I",
      "8",
      "-J",
      "-o",
      "NAME,SIZE,TYPE,TRAN,RM,MOUNTPOINT"
    ]);
    const selectedDevice = getLargestUsbStorageCandidate(stdout);
    const devicePath = getDevicePath(selectedDevice.name);

    await runCommand("sudo", ["-n", "mount", devicePath, USB_MOUNT_PATH]);

    return {
      success: true,
      mounted: true,
      mountPath: USB_MOUNT_PATH,
      devicePath,
      selectedDevice: {
        name: selectedDevice.name,
        size: selectedDevice.size,
        type: selectedDevice.type,
        parentName: selectedDevice.parentName,
        parentTransport: selectedDevice.parentTransport,
        parentRemovable: selectedDevice.parentRemovable
      }
    };
  }

  async function runMongoBackupToUsb() {
    if (backupInProgress) {
      throw new Error("A MongoDB USB backup is already in progress.");
    }

    backupInProgress = runMongoBackupToUsbInternal().finally(() => {
      backupInProgress = null;
    });

    return backupInProgress;
  }

  async function runMongoBackupToUsbInternal() {
    const platform = os.platform();

    if (platform !== "linux") {
      return {
        success: false,
        available: false,
        platform,
        message: `MongoDB USB backup is unavailable on ${platform}.`
      };
    }

    await ensureUsbMountDirectory();

    if (!(await isUsbDriveMounted())) {
      throw new Error(`No disk is mounted at ${USB_MOUNT_PATH}. Insert a USB drive and try again.`);
    }

    const backupName = `chitrac-backup-${DateTime.now().toFormat("yyyyMMdd-HHmmss")}`;
    const backupPath = path.join(USB_MOUNT_PATH, backupName);
    const databaseName = getConfiguredMongoDatabaseName();
    const mongoUri = getConfiguredMongoUri();

    await fs.promises.mkdir(backupPath, { recursive: true });
    await runCommand("mongodump", ["--uri", mongoUri, "--db", databaseName, "--out", backupPath], {
      timeout: 1000 * 60 * 30
    });

    return {
      success: true,
      available: true,
      platform,
      database: databaseName,
      mountPath: USB_MOUNT_PATH,
      backupPath
    };
  }

  async function mountDriveLinuxWithRetry() {
    let lastError = null;

    for (let attempt = 1; attempt <= USB_MOUNT_RETRY_COUNT; attempt++) {
      try {
        if (attempt > 1) {
          await sleep(USB_MOUNT_RETRY_DELAY_MS);
        }

        return await mountDriveLinux();
      } catch (error) {
        lastError = error;
        logger.warn(`USB mount attempt ${attempt} failed: ${error.message}`);
      }
    }

    throw lastError;
  }

  async function unmountDriveLinux() {
    const platform = os.platform();

    if (platform !== "linux") {
      return {
        success: false,
        unmounted: false,
        platform,
        message: `USB drive unmounting is unavailable on ${platform}.`
      };
    }

    if (!(await isUsbDriveMounted())) {
      return {
        success: true,
        unmounted: false,
        platform,
        mountPath: USB_MOUNT_PATH,
        message: `No drive is mounted at ${USB_MOUNT_PATH}.`
      };
    }

    await runCommand("sudo", ["-n", "umount", USB_MOUNT_PATH]);

    return {
      success: true,
      unmounted: true,
      platform,
      mountPath: USB_MOUNT_PATH
    };
  }

  async function handleMongoUsbBackupRequest(req, res) {
    try {
      const result = await runMongoBackupToUsb();

      if (result.success === false) {
        return res.json(result);
      }

      logger.warn("Level 0 user created MongoDB backup to USB drive.", result);
      return res.json(result);
    } catch (error) {
      logger.error("Failed to create MongoDB backup to USB drive:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to create MongoDB backup to USB drive",
        details: error.message
      });
    }
  }

  function registerUsbDriveListeners() {
    if (!usbPackage?.usb?.on) {
      logger.warn("USB package is unavailable; USB attach/detach backup listeners were not registered.");
      return;
    }

    usbPackage.usb.on("attach", async (device) => {
      if (!isUsbMassStorageDevice(device)) {
        logger.info("Non-storage USB device attached; skipping drive mount.");
        return;
      }

      try {
        const result = await mountDriveLinuxWithRetry();
        logger.info("USB device attached.", result);
      } catch (error) {
        logger.error("Failed to mount USB drive after attach event:", error);
      }
    });

    usbPackage.usb.on("detach", async (device) => {
      if (!isUsbMassStorageDevice(device)) {
        logger.info("Non-storage USB device detached; skipping drive unmount.");
        return;
      }

      try {
        const result = await unmountDriveLinux();
        logger.info("USB device detached.", result);
      } catch (error) {
        logger.error("Failed to unmount USB drive after detach event:", error);
      }
    });

    if (typeof usbPackage.usb.unrefHotplugEvents === "function") {
      usbPackage.usb.unrefHotplugEvents();
    }

    logger.info("USB attach/detach listeners registered.");
  }

  registerUsbDriveListeners();



  // Helper function to normalize PPM to PPH
  function normalizePPH(std) {
    const n = Number(std) || 0;
    return n < 60 ? n * 60 : n; // treat <60 as PPM => convert to PPH
  }

  // Helper function to get operator name from database
  async function getOperatorName(db, operatorId) {
    try {
      const operator = await db.collection(config.operatorCollectionName).findOne({
        $or: [{ id: operatorId }, { code: operatorId }]
      });
      return operator?.name || `Operator ${operatorId}`;
    } catch (error) {
      return `Operator ${operatorId}`;
    }
  }

  // Helper function to get item details from database
  async function getItemDetails(db, itemId) {
    try {
      const item = await db.collection(config.itemCollectionName).findOne({ id: itemId });
      return {
        id: itemId,
        name: item?.name || `Item ${itemId}`,
        standard: item?.standard || 0
      };
    } catch (error) {
      return { id: itemId, name: `Item ${itemId}`, standard: 0 };
    }
  }

  // Helper function to convert program.items object to array
  function extractItemsArray(programItems) {
    if (!programItems) return [];
    if (Array.isArray(programItems)) return programItems;
    
    // Convert object with numeric keys to array
    const itemsArray = [];
    Object.keys(programItems).forEach(key => {
      if (programItems[key] && programItems[key].id) {
        itemsArray.push(programItems[key]);
      }
    });
    return itemsArray;
  }

  // ==================== CACHE BUILDER HELPER FUNCTIONS ====================
  // Copied from machine-simulator/simulator-cache-builder.js for daily totals calculation

  /**
   * Helper function to calculate overlap factor between session and query window
   */

  /**
   * Safe number extraction
   */
  function safe(n) {
    return (typeof n === "number" && isFinite(n) ? n : 0);
  }

  /**
   * Builds daily totals for a machine using session arrays
   */
  function buildMachineDailyTotal({ machineSerial, machineName, machineSessions, faultSessions, queryStart, queryEnd }) {
    try {
      const SYSTEM_TIMEZONE = 'America/Chicago';
      
      // Calculate totals using overlap logic
      let runtimeSec = 0, workedTimeSec = 0, timeCreditSec = 0;
      let totalCounts = 0, totalMisfeeds = 0;

      for (const s of machineSessions) {
        const { factor } = overlap(s.timestamps?.start, s.timestamps?.end, queryStart, queryEnd);
        runtimeSec += safe(s.runtime) * factor;
        workedTimeSec += safe(s.workTime) * factor;
        timeCreditSec += safe(s.totalTimeCredit) * factor;
        totalCounts += safe(s.totalCount) * factor;
        totalMisfeeds += safe(s.misfeedCount) * factor;
      }

      // Calculate fault time and count
      let faultTimeSec = 0;
      let totalFaults = 0;

      for (const fs of faultSessions) {
        const sStart = fs.timestamps?.start;
        const sEnd = fs.timestamps?.end || queryEnd;
        const { ovSec, fullSec } = overlap(sStart, sEnd, queryStart, queryEnd);
        
        if (ovSec === 0) continue;
        else totalFaults += 1;
        
        const ft = safe(fs.faulttime);
        if (ft > 0 && fullSec > 0) {
          const factor = ovSec / fullSec;
          faultTimeSec += ft * factor;
        } else {
          faultTimeSec += ovSec;
        }
      }

      // Calculate paused time with proper clamping
      const windowMs = queryEnd - queryStart;
      const runtimeMs = Math.round(runtimeSec * 1000);
      const faultTimeMs = Math.round(faultTimeSec * 1000);
      const workedTimeMs = Math.round(workedTimeSec * 1000);
      const timeCreditMs = Math.round(timeCreditSec * 1000);
      
      const nonRunMs = Math.max(0, windowMs - runtimeMs);
      const faultClampedMs = Math.min(faultTimeMs, nonRunMs);
      const pausedTimeMs = Math.max(0, nonRunMs - faultClampedMs);
      
      const dtLocal = DateTime.fromJSDate(queryStart, { zone: SYSTEM_TIMEZONE });
      const dateStr = dtLocal.toFormat('yyyy-MM-dd');
      const dateObj = dtLocal.startOf('day').toUTC().toJSDate();

      return {
        _id: `machine-${machineSerial}-${dateStr}`,
        entityType: 'machine',
        machineSerial: machineSerial,
        machineName: machineName,
        date: dateStr,
        dateObj: dateObj,
        
        runtimeMs: runtimeMs,
        faultTimeMs: faultClampedMs,
        workedTimeMs: workedTimeMs,
        pausedTimeMs: pausedTimeMs,
        
        totalFaults: totalFaults,
        totalCounts: Math.round(totalCounts),
        totalMisfeeds: Math.round(totalMisfeeds),
        totalTimeCreditMs: timeCreditMs,
        
        lastUpdated: DateTime.now().setZone(SYSTEM_TIMEZONE).toJSDate(),
        timeRange: { start: queryStart, end: queryEnd },
        version: '1.0.0'
      };
    } catch (error) {
      logger.error(`Error building machine daily total for machine ${machineSerial}:`, error);
      return null;
    }
  }

  /**
   * Builds daily totals for operator-machine combinations
   */
  function buildOperatorMachineDailyTotal({ operatorId, operatorName, machineSerial, machineName, operatorSessions, queryStart, queryEnd }) {
    try {
      const SYSTEM_TIMEZONE = 'America/Chicago';
      
      let workedTimeSec = 0, timeCreditSec = 0;
      let totalCounts = 0, totalMisfeeds = 0;

      for (const s of operatorSessions) {
        const { factor } = overlap(s.timestamps?.start, s.timestamps?.end, queryStart, queryEnd);
        workedTimeSec += safe(s.workTime) * factor;
        timeCreditSec += safe(s.totalTimeCredit) * factor;
        totalCounts += safe(s.totalCount) * factor;
        totalMisfeeds += safe(s.misfeedCount) * factor;
      }

      const windowMs = queryEnd - queryStart;
      const runtimeMs = Math.round(workedTimeSec * 1000);
      const workedTimeMs = Math.round(workedTimeSec * 1000);
      const timeCreditMs = Math.round(timeCreditSec * 1000);
      const faultTimeMs = 0;
      const pausedTimeMs = Math.max(0, windowMs - runtimeMs);
      
      const dtLocal = DateTime.fromJSDate(queryStart, { zone: SYSTEM_TIMEZONE });
      const dateStr = dtLocal.toFormat('yyyy-MM-dd');
      const dateObj = dtLocal.startOf('day').toUTC().toJSDate();

      return {
        _id: `operator-machine-${operatorId}-${machineSerial}-${dateStr}`,
        entityType: 'operator-machine',
        operatorId: operatorId,
        operatorName: operatorName,
        machineSerial: machineSerial,
        machineName: machineName,
        date: dateStr,
        dateObj: dateObj,
        
        runtimeMs: runtimeMs,
        faultTimeMs: faultTimeMs,
        workedTimeMs: workedTimeMs,
        pausedTimeMs: pausedTimeMs,
        
        totalFaults: 0,
        totalCounts: Math.round(totalCounts),
        totalMisfeeds: Math.round(totalMisfeeds),
        totalTimeCreditMs: timeCreditMs,
        
        lastUpdated: DateTime.now().setZone(SYSTEM_TIMEZONE).toJSDate(),
        timeRange: { start: queryStart, end: queryEnd },
        version: '1.0.0'
      };
    } catch (error) {
      logger.error(`Error building operator daily total for operator ${operatorId} on machine ${machineSerial}:`, error);
      return null;
    }
  }

  /**
   * Builds daily totals for item-machine combinations
   */
  function buildItemMachineDailyTotal({ itemId, itemName, machineSerial, machineName, itemSessions, queryStart, queryEnd }) {
    try {
      const SYSTEM_TIMEZONE = 'America/Chicago';
      
      let workedTimeSec = 0, timeCreditSec = 0;
      let totalCounts = 0, totalMisfeeds = 0;
      let itemStandard = 0;

      for (const s of itemSessions) {
        const { factor } = overlap(s.timestamps?.start, s.timestamps?.end, queryStart, queryEnd);
        workedTimeSec += safe(s.workTime) * factor;
        timeCreditSec += safe(s.totalTimeCredit) * factor;
        totalCounts += safe(s.totalCount) * factor;
        totalMisfeeds += safe(s.misfeedCount) * factor;
        
        if (!itemStandard && s.item?.standard) {
          itemStandard = s.item.standard;
        }
      }

      const windowMs = queryEnd - queryStart;
      const runtimeMs = Math.round(workedTimeSec * 1000);
      const workedTimeMs = Math.round(workedTimeSec * 1000);
      const timeCreditMs = Math.round(timeCreditSec * 1000);
      const faultTimeMs = 0;
      const pausedTimeMs = Math.max(0, windowMs - runtimeMs);
      
      const dtLocal = DateTime.fromJSDate(queryStart, { zone: SYSTEM_TIMEZONE });
      const dateStr = dtLocal.toFormat('yyyy-MM-dd');
      const dateObj = dtLocal.startOf('day').toUTC().toJSDate();

      return {
        _id: `machine-item-${machineSerial}-${itemId}-${dateStr}`,
        entityType: 'machine-item',
        itemId: itemId,
        itemName: itemName || `Item ${itemId}`,
        machineSerial: machineSerial,
        machineName: machineName || `Serial ${machineSerial}`,
        date: dateStr,
        dateObj: dateObj,
        
        runtimeMs: runtimeMs,
        faultTimeMs: faultTimeMs,
        workedTimeMs: workedTimeMs,
        pausedTimeMs: pausedTimeMs,
        
        totalFaults: 0,
        totalCounts: Math.round(totalCounts),
        totalMisfeeds: Math.round(totalMisfeeds),
        totalTimeCreditMs: timeCreditMs,
        
        itemStandard: itemStandard,
        
        lastUpdated: DateTime.now().setZone(SYSTEM_TIMEZONE).toJSDate(),
        timeRange: { start: queryStart, end: queryEnd },
        version: '1.0.0'
      };
    } catch (error) {
      logger.error(`Error building item-machine daily total for item ${itemId} on machine ${machineSerial}:`, error);
      return null;
    }
  }

  /**
   * Builds daily totals for items aggregated plant-wide
   */
  function buildItemDailyTotal({ itemId, itemName, itemStandard, machineSerial, itemSessions, queryStart, queryEnd, source = 'backfill' }) {
    try {
      const SYSTEM_TIMEZONE = 'America/Chicago';
      
      let workedTimeSec = 0, timeCreditSec = 0;
      let totalCounts = 0, totalMisfeeds = 0;
      let totalRuntimeSec = 0;

      for (const s of itemSessions) {
        const { factor } = overlap(s.timestamps?.start, s.timestamps?.end, queryStart, queryEnd);
        workedTimeSec += safe(s.workTime) * factor;
        timeCreditSec += safe(s.totalTimeCredit) * factor;
        totalCounts += safe(s.totalCount) * factor;
        totalMisfeeds += safe(s.misfeedCount) * factor;
        totalRuntimeSec += safe(s.runtime) * factor;
      }

      const workedTimeMs = Math.round(workedTimeSec * 1000);
      const timeCreditMs = Math.round(timeCreditSec * 1000);
      const runtimeMs = Math.round(totalRuntimeSec * 1000);
      
      const dtLocal = DateTime.fromJSDate(queryStart, { zone: SYSTEM_TIMEZONE });
      const dateStr = dtLocal.toFormat('yyyy-MM-dd');
      const dateObj = dtLocal.startOf('day').toUTC().toJSDate();

      return {
        _id: `item-${itemId}-${dateStr}`,
        entityType: 'item',
        itemId: itemId,
        itemName: itemName || `Item ${itemId}`,
        date: dateStr,
        dateObj: dateObj,
        
        runtimeMs: runtimeMs,
        workedTimeMs: workedTimeMs,
        totalTimeCreditMs: timeCreditMs,
        totalCounts: Math.round(totalCounts),
        totalMisfeeds: Math.round(totalMisfeeds),
        
        itemStandard: itemStandard,
        contributingMachine: machineSerial,
        source: source,
        
        lastUpdated: DateTime.now().setZone(SYSTEM_TIMEZONE).toJSDate(),
        timeRange: { start: queryStart, end: queryEnd },
        version: '1.0.0'
      };
    } catch (error) {
      logger.error(`Error building item daily total for item ${itemId}:`, error);
      return null;
    }
  }

  /**
   * Builds daily totals for operator-item combinations
   */
  function buildOperatorItemDailyTotal({ operatorId, operatorName, itemId, itemName, machineSerial, machineName, operatorSessions, queryStart, queryEnd, source = 'backfill' }) {
    try {
      const SYSTEM_TIMEZONE = 'America/Chicago';
      
      let workedTimeSec = 0, timeCreditSec = 0;
      let totalCounts = 0, totalMisfeeds = 0;
      let itemStandard = 0;

      for (const s of operatorSessions) {
        const itemIndex = s.items?.findIndex(it => it.id === itemId);
        
        if (itemIndex === -1 || itemIndex === undefined) {
          continue;
        }

        const { factor } = overlap(s.timestamps?.start, s.timestamps?.end, queryStart, queryEnd);
        
        const countForItem = safe(s.totalCountByItem?.[itemIndex] || 0);
        const timeCreditForItem = safe(s.timeCreditByItem?.[itemIndex] || 0);
        
        totalCounts += countForItem * factor;
        timeCreditSec += timeCreditForItem * factor;
        
        const misfeedsForItem = (s.misfeeds || []).filter(m => m.item?.id === itemId).length;
        totalMisfeeds += misfeedsForItem * factor;
        
        const totalCountInSession = safe(s.totalCount || 0);
        if (totalCountInSession > 0) {
          const itemProportion = countForItem / totalCountInSession;
          workedTimeSec += safe(s.workTime) * factor * itemProportion;
        }
        
        if (!itemStandard && s.items?.[itemIndex]?.standard) {
          itemStandard = s.items[itemIndex].standard;
        }
      }

      const workedTimeMs = Math.round(workedTimeSec * 1000);
      const timeCreditMs = Math.round(timeCreditSec * 1000);
      
      const dtLocal = DateTime.fromJSDate(queryStart, { zone: SYSTEM_TIMEZONE });
      const dateStr = dtLocal.toFormat('yyyy-MM-dd');
      const dateObj = dtLocal.startOf('day').toUTC().toJSDate();

      return {
        _id: `operator-item-${operatorId}-${itemId}-${machineSerial}-${dateStr}`,
        entityType: 'operator-item',
        operatorId: operatorId,
        operatorName: operatorName,
        itemId: itemId,
        itemName: itemName || `Item ${itemId}`,
        machineSerial: machineSerial,
        machineName: machineName,
        date: dateStr,
        dateObj: dateObj,
        
        workedTimeMs: workedTimeMs,
        totalTimeCreditMs: timeCreditMs,
        
        totalCounts: Math.round(totalCounts),
        totalMisfeeds: Math.round(totalMisfeeds),
        
        itemStandard: itemStandard,
        source: source,
        
        lastUpdated: DateTime.now().setZone(SYSTEM_TIMEZONE).toJSDate(),
        timeRange: { start: queryStart, end: queryEnd },
        version: '1.0.0'
      };
    } catch (error) {
      logger.error(`Error building operator-item daily total for operator ${operatorId} and item ${itemId}:`, error);
      return null;
    }
  }

  /**
   * Upserts daily totals to cache collection
   */
  async function upsertDailyTotalsToCache(db, dailyTotals, collectionName = 'totals-daily') {
    try {
      if (!dailyTotals || dailyTotals.length === 0) {
        logger.warn('No daily totals to upsert');
        return { upsertedCount: 0, modifiedCount: 0 };
      }

      const cacheCollection = db.collection(collectionName);
      
      logger.info(`Upserting ${dailyTotals.length} records to ${collectionName}...`);
      
      const { toNewTotalsDocument } = require("../../utils/totalsSchema");
      const ops = dailyTotals.map((total) => {
        const normalized = toNewTotalsDocument(total);
        return {
          updateOne: {
            filter: { id: normalized.id },
            update: { $set: normalized },
            upsert: true,
          },
        };
      });

      const result = await cacheCollection.bulkWrite(ops, { ordered: false });
      
      logger.info(`Upserted ${result.upsertedCount} new, modified ${result.modifiedCount} existing records`);
      
      return {
        upsertedCount: result.upsertedCount,
        modifiedCount: result.modifiedCount
      };
    } catch (error) {
      logger.error('Error upserting daily totals to cache:', error);
      throw error;
    }
  }

  // ==================== END CACHE BUILDER HELPER FUNCTIONS ====================

  // Backfills write historical data; reads and unsupported methods must never run them.
  router.all(["/backfill", "/backfill-totals"], (req, res, next) => {
    if (req.method === "POST") return next();
    return res.set("Allow", "POST").status(405).json({ error: "Use POST to run a backfill" });
  });

  router.post("/backfill", async (req, res) => {
    try {
      // Step 1: Parse and validate input date
      // Accept query parameters on POST for existing maintenance scripts.
      const date = req.body?.date ?? req.query.date;
      const overwrite = req.body?.overwrite ?? req.query.overwrite;
      
      if (!date) {
        return res.status(400).json({ error: "Date parameter is required (format: YYYY-MM-DD)" });
      }

      const inputDate = typeof date === 'string'
        ? DateTime.fromISO(date, { zone: 'America/Chicago' })
        : DateTime.invalid('Date must be a string');
      if (!inputDate.isValid) {
        return res.status(400).json({ error: "Invalid date format. Use YYYY-MM-DD" });
      }

      const allowOverwrite = overwrite === true || overwrite === 'true';

      // Calculate day boundaries
      const dayStart = inputDate.startOf('day').toJSDate();
      const dayEnd = inputDate.endOf('day').toJSDate();

      logger.info(`Backfilling sessions for ${date} (${dayStart.toISOString()} to ${dayEnd.toISOString()}) - Overwrite: ${allowOverwrite}`);

      // Step 2: Get collection references
      const machineSessionColl = db.collection('machine-session');
      const operatorSessionColl = db.collection('operator-session');
      const itemSessionColl = db.collection('item-session');
      const faultSessionColl = db.collection('fault-session');
      const stateColl = db.collection('state');
      const countColl = db.collection('count');
      
      // Check for existing sessions across all session types
      const [existingMachineSessions, existingOperatorSessions, existingItemSessions, existingFaultSessions] = await Promise.all([
        machineSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        operatorSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        itemSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        faultSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray()
      ]);

      const totalExisting = existingMachineSessions.length + existingOperatorSessions.length + 
                            existingItemSessions.length + existingFaultSessions.length;

      // TODO: UNCOMMENT TO ENABLE SESSION EXISTENCE BLOCKING
      /*
      if (totalExisting > 0 && !allowOverwrite) {
        return res.status(409).json({ 
          error: "Sessions already exist for this date. Use ?overwrite=true to force rebuild.",
          existingSessions: {
            machineSessions: existingMachineSessions.length,
            operatorSessions: existingOperatorSessions.length,
            itemSessions: existingItemSessions.length,
            faultSessions: existingFaultSessions.length,
            total: totalExisting
          }
        });
      }
      */

      // Build set of machine serials that already have sessions (to skip if not overwriting)
      const existingSerials = new Set(existingMachineSessions.map(s => s.machine?.serial).filter(Boolean));
      
      if (existingSerials.size > 0) {
        logger.warn(`Found existing sessions for ${existingSerials.size} machines on ${date}. ${allowOverwrite ? 'Will overwrite.' : 'Will skip.'}`);
      }

      // TODO: UNCOMMENT TO ENABLE OVERWRITE (Delete existing sessions)
      /*
      if (allowOverwrite && totalExisting > 0) {
        logger.info(`Deleting ${totalExisting} existing sessions for ${date}...`);
        
        const deleteResults = await Promise.all([
          machineSessionColl.deleteMany({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }),
          operatorSessionColl.deleteMany({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }),
          itemSessionColl.deleteMany({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }),
          faultSessionColl.deleteMany({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } })
        ]);
        
        const totalDeleted = deleteResults.reduce((sum, result) => sum + result.deletedCount, 0);
        logger.info(`Deleted ${totalDeleted} existing sessions`);
        
        // Clear the existingSerials set since we deleted them
        existingSerials.clear();
      }
      */

      // Step 3: Query all states for the day, sorted chronologically
      const allStates = await stateColl.find({
        "timestamps.create": { $gte: dayStart, $lte: dayEnd }
      }).sort({ "timestamps.create": 1 }).toArray();

      if (allStates.length === 0) {
        return res.status(404).json({ 
          error: "No state records found for this date",
          date: date,
          dayStart: dayStart.toISOString(),
          dayEnd: dayEnd.toISOString()
        });
      }

      logger.info(`Found ${allStates.length} state records for ${date}`);

      // Step 4: Query all counts for the day
      const allCounts = await countColl.find({
        "timestamps.create": { $gte: dayStart, $lte: dayEnd }
      }).sort({ "timestamps.create": 1 }).toArray();

      logger.info(`Found ${allCounts.length} count records for ${date}`);

      // Step 5: Group states by machine
      const statesByMachine = {};
      for (const state of allStates) {
        const serial = state.machine?.serial;
        if (!serial) continue;
        
        if (!statesByMachine[serial]) {
          statesByMachine[serial] = {
            machine: state.machine,
            states: []
          };
        }
        statesByMachine[serial].states.push(state);
      }

      // Step 6: Group counts by machine
      const countsByMachine = {};
      for (const count of allCounts) {
        const serial = count.machine?.serial;
        if (!serial) continue;
        
        if (!countsByMachine[serial]) {
          countsByMachine[serial] = [];
        }
        countsByMachine[serial].push(count);
      }

      // Results containers
      const backfilledSessions = {
        machineSessions: [],
        operatorSessions: [],
        itemSessions: [],
        faultSessions: []
      };

      const skippedMachines = [];

      // Helper function to end machine session
      async function endMachineSession(session, endState) {
        session.timestamps.end = recordTimestamp(endState);
        session.endState = endState;
        session.states.push(endState);

        // Calculate stats
        const start = DateTime.fromJSDate(session.timestamps.start);
        const end = DateTime.fromJSDate(session.timestamps.end);
        const runtime = end.diff(start, 'seconds').seconds;

        const activeStations = Array.isArray(session.operators) ? session.operators.filter(op => op.id !== -1).length : 0;
        const workTime = runtime * activeStations;

        const totalCount = session.counts.length;
        const misfeedCount = session.misfeeds.length;

        // Calculate per-item stats
        let totalTimeCredit = 0;
        const totalByItem = [];
        const timeCreditByItem = [];

        if (session.items.length === 1) {
          const item = session.items[0];
          const pph = normalizePPH(item.standard);
          if (pph > 0) {
            totalTimeCredit = totalCount / (pph / 3600);
            totalByItem.push(totalCount);
            timeCreditByItem.push(Number(totalTimeCredit.toFixed(2)));
          } else {
            totalByItem.push(0);
            timeCreditByItem.push(0);
          }
        } else {
          const itemTypeCounts = {};
          for (const count of session.counts) {
            const itemId = count.item?.id;
            if (itemId) {
              itemTypeCounts[itemId] = (itemTypeCounts[itemId] || 0) + 1;
            }
          }

          for (const item of session.items) {
            const countTotal = itemTypeCounts[item.id] || 0;
            const pph = normalizePPH(item.standard);

            totalByItem.push(countTotal);

            if (pph > 0) {
              const itemTimeCredit = countTotal / (pph / 3600);
              timeCreditByItem.push(Number(itemTimeCredit.toFixed(2)));
              totalTimeCredit += itemTimeCredit;
            } else {
              timeCreditByItem.push(0);
            }
          }
        }

        session.activeStations = activeStations;
        session.runtime = Math.round(runtime);
        session.workTime = Math.round(workTime);
        session.totalCount = totalCount;
        session.misfeedCount = misfeedCount;
        session.totalTimeCredit = Number(totalTimeCredit.toFixed(2));
        session.totalByItem = totalByItem;
        session.timeCreditByItem = timeCreditByItem;
      }

      // Helper function to end operator session
      async function endOperatorSession(session, endState) {
        session.timestamps.end = recordTimestamp(endState);
        session.endState = endState;
        session.states.push(endState);

        const start = DateTime.fromJSDate(session.timestamps.start);
        const end = DateTime.fromJSDate(session.timestamps.end);
        const runtime = end.diff(start, 'seconds').seconds;
        const workTime = runtime;

        const totalCount = session.counts.length;
        const misfeedCount = session.misfeeds.length;

        const byItem = session.items.map((it) => {
          const countTotal = session.counts.reduce((acc, c) => acc + (c.item?.id === it.id ? 1 : 0), 0);
          const pph = normalizePPH(Number(it.standard) || 0);
          const tci = pph > 0 ? countTotal / (pph / 3600) : 0;
          return { countTotal, tci };
        });

        const totalCountByItem = byItem.map(x => x.countTotal);
        const timeCreditByItem = byItem.map(x => Number(x.tci.toFixed(2)));
        const totalTimeCredit = Number(byItem.reduce((a, x) => a + x.tci, 0).toFixed(2));

        session.runtime = Math.round(runtime);
        session.workTime = Math.round(workTime);
        session.totalCount = totalCount;
        session.misfeedCount = misfeedCount;
        session.totalCountByItem = totalCountByItem;
        session.timeCreditByItem = timeCreditByItem;
        session.totalTimeCredit = totalTimeCredit;
      }

      // Helper function to end item session
      async function endItemSession(session, endState) {
        session.timestamps.end = recordTimestamp(endState);
        session.endState = endState;
        session.states.push(endState);

        const start = DateTime.fromJSDate(session.timestamps.start);
        const end = DateTime.fromJSDate(session.timestamps.end);
        const runtime = end.diff(start, 'seconds').seconds;

        const activeStations = Array.isArray(session.operators) ? session.operators.length : 0;
        const workTime = runtime * activeStations;

        const itemId = session.item?.id;
        const totalCount = (session.counts || []).filter(c => c.item?.id === itemId).length;
        const misfeedCount = (session.misfeeds || []).filter(m => m.item?.id === itemId).length;

        const std = Number(session.item?.standard) || 0;
        const pph = std < 60 ? std * 60 : std;
        const totalTimeCredit = pph > 0 ? Number((totalCount / (pph / 3600)).toFixed(2)) : 0;

        session.activeStations = activeStations;
        session.runtime = Math.round(runtime);
        session.workTime = Math.round(workTime);
        session.totalCount = totalCount;
        session.misfeedCount = misfeedCount;
        session.totalTimeCredit = totalTimeCredit;
      }

      // Step 7: Process each machine's states to create sessions
      for (const [serial, machineData] of Object.entries(statesByMachine)) {
        const serialNum = parseInt(serial);
        
        // Skip machines that already have sessions (unless overwrite is enabled)
        if (existingSerials.has(serialNum) && !allowOverwrite) {
          logger.info(`Skipping machine ${serialNum} - sessions already exist`);
          skippedMachines.push({ serial: serialNum, reason: 'Sessions already exist' });
          continue;
        }
        
        const states = machineData.states;
        const counts = countsByMachine[serial] || [];
        
        logger.info(`Processing ${states.length} states for machine ${serial}`);

        // Track active sessions
        let currentMachineSession = null;
        let currentOperatorSessions = new Map(); // operatorId -> session
        let currentItemSessions = new Map(); // itemId -> session
        let currentFaultSession = null;

        for (let i = 0; i < states.length; i++) {
          const state = states[i];
          const statusCode = state.status?.code;

          // Check if this is a Running state (code 1)
          if (isRunning(statusCode)) {
            // Start new machine session if not already in one
            if (!currentMachineSession) {
              // Get unique items from program.items
              const itemsInProgram = extractItemsArray(state.program?.items);
              const uniqueItemIds = [...new Set(itemsInProgram.map(it => it.id).filter(id => id && id > 0))];
              
              // Get item details from database
              const itemsWithDetails = await Promise.all(
                uniqueItemIds.map(id => getItemDetails(db, id))
              );

              // Get operator details with names
              const operatorsWithNames = await Promise.all(
                (state.operators || [])
                  .filter(op => op.id !== -1)
                  .map(async (op) => ({
                    id: op.id,
                    name: await getOperatorName(db, op.id),
                    station: op.station
                  }))
              );

              // Create machine session
              currentMachineSession = {
                timestamps: { start: recordTimestamp(state) },
                counts: [],
                misfeeds: [],
                states: [state],
                items: itemsWithDetails,
                operators: operatorsWithNames,
                startState: state,
                machine: state.machine,
                program: {
                  mode: state.program?.mode || "smallPiece",
                  programNumber: state.program?.programNumber || 1,
                  batchNumber: state.program?.batchNumber || 0,
                  accountNumber: state.program?.accountNumber || 0,
                  speed: state.program?.speed || 0,
                  stations: state.program?.stations || 0
                },
                totalByItem: itemsWithDetails.map(() => 0),
                timeCreditByItem: itemsWithDetails.map(() => 0)
              };

              // Start operator sessions
              for (const op of operatorsWithNames) {
                const opSession = {
                  timestamps: { start: recordTimestamp(state) },
                  counts: [],
                  misfeeds: [],
                  states: [state],
                  items: itemsWithDetails,
                  operator: op,
                  startState: state,
                  machine: state.machine,
                  program: currentMachineSession.program,
                  runtime: 0,
                  workTime: 0,
                  totalCount: 0,
                  misfeedCount: 0,
                  totalCountByItem: itemsWithDetails.map(() => 0),
                  timeCreditByItem: itemsWithDetails.map(() => 0),
                  totalTimeCredit: 0
                };
                currentOperatorSessions.set(op.id, opSession);
              }

              // Start item sessions
              for (const item of itemsWithDetails) {
                const itemSession = {
                  timestamps: { start: recordTimestamp(state) },
                  counts: [],
                  misfeeds: [],
                  states: [state],
                  item: item,
                  operators: operatorsWithNames,
                  startState: state,
                  machine: state.machine,
                  program: currentMachineSession.program,
                  activeStations: operatorsWithNames.length,
                  runtime: 0,
                  workTime: 0,
                  totalCount: 0,
                  misfeedCount: 0,
                  totalTimeCredit: 0
                };
                currentItemSessions.set(item.id, itemSession);
              }

              logger.info(`Started machine session for ${serial} at ${recordTimestamp(state).toISOString()}`);
            } else {
              // Add state to existing session
              currentMachineSession.states.push(state);
              currentOperatorSessions.forEach(opSession => opSession.states.push(state));
              currentItemSessions.forEach(itemSession => itemSession.states.push(state));
            }

            // End fault session if one is active
            if (currentFaultSession) {
              currentFaultSession.timestamps.end = recordTimestamp(state);
              currentFaultSession.endState = state;
              currentFaultSession.states.push(state);

              // Calculate fault session stats
              const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
              const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
              const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
              const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;
              const workTimeMissed = faulttime * activeStations;

              currentFaultSession.faulttime = Math.round(faulttime);
              currentFaultSession.workTimeMissed = Math.round(workTimeMissed);
              currentFaultSession.activeStations = activeStations;

              backfilledSessions.faultSessions.push(currentFaultSession);
              currentFaultSession = null;
            }
          } 
          // Check if this is a Fault state (code >= 2)
          else if (isFault(statusCode)) {
            // End machine session if one is active
            if (currentMachineSession) {
              await endMachineSession(currentMachineSession, state);
              backfilledSessions.machineSessions.push(currentMachineSession);
              
              // End operator sessions
              for (const [opId, opSession] of currentOperatorSessions) {
                await endOperatorSession(opSession, state);
                backfilledSessions.operatorSessions.push(opSession);
              }
              currentOperatorSessions.clear();

              // End item sessions
              for (const [itemId, itemSession] of currentItemSessions) {
                await endItemSession(itemSession, state);
                backfilledSessions.itemSessions.push(itemSession);
              }
              currentItemSessions.clear();

              currentMachineSession = null;
            }

            // Start fault session if not already in one
            if (!currentFaultSession) {
              // Get unique items from program.items
              const itemsInProgram = extractItemsArray(state.program?.items);
              const uniqueItemIds = [...new Set(itemsInProgram.map(it => it.id).filter(id => id && id > 0))];
              
              const itemsWithDetails = await Promise.all(
                uniqueItemIds.map(id => getItemDetails(db, id))
              );

              const operatorsWithNames = await Promise.all(
                (state.operators || [])
                  .filter(op => op.id !== -1)
                  .map(async (op) => ({
                    id: op.id,
                    name: await getOperatorName(db, op.id),
                    station: op.station
                  }))
              );

              currentFaultSession = {
                timestamps: { start: recordTimestamp(state) },
                items: itemsWithDetails,
                operators: operatorsWithNames,
                states: [state],
                startState: state,
                machine: state.machine,
                program: {
                  mode: state.program?.mode || "smallPiece",
                  programNumber: state.program?.programNumber || 1,
                  batchNumber: state.program?.batchNumber || 0,
                  accountNumber: state.program?.accountNumber || 0,
                  speed: state.program?.speed || 0,
                  stations: state.program?.stations || 0
                },
                activeStations: operatorsWithNames.length
              };
            } else {
              // Add state to existing fault session
              currentFaultSession.states.push(state);
            }
          }
          // Timeout state (code 0)
          else if (isPaused(statusCode)) {
            // End machine session if one is active
            if (currentMachineSession) {
              await endMachineSession(currentMachineSession, state);
              backfilledSessions.machineSessions.push(currentMachineSession);
              
              // End operator sessions
              for (const [opId, opSession] of currentOperatorSessions) {
                await endOperatorSession(opSession, state);
                backfilledSessions.operatorSessions.push(opSession);
              }
              currentOperatorSessions.clear();

              // End item sessions
              for (const [itemId, itemSession] of currentItemSessions) {
                await endItemSession(itemSession, state);
                backfilledSessions.itemSessions.push(itemSession);
              }
              currentItemSessions.clear();

              currentMachineSession = null;
            }

            // End fault session if one is active
            if (currentFaultSession) {
              currentFaultSession.timestamps.end = recordTimestamp(state);
              currentFaultSession.endState = state;
              currentFaultSession.states.push(state);

              // Calculate fault session stats
              const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
              const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
              const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
              const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;
              const workTimeMissed = faulttime * activeStations;

              currentFaultSession.faulttime = Math.round(faulttime);
              currentFaultSession.workTimeMissed = Math.round(workTimeMissed);
              currentFaultSession.activeStations = activeStations;

              backfilledSessions.faultSessions.push(currentFaultSession);
              currentFaultSession = null;
            }
          }
        }

        // End any remaining open sessions at end of day
        if (currentMachineSession) {
          const endState = states[states.length - 1];
          await endMachineSession(currentMachineSession, endState);
          backfilledSessions.machineSessions.push(currentMachineSession);

          for (const [opId, opSession] of currentOperatorSessions) {
            await endOperatorSession(opSession, endState);
            backfilledSessions.operatorSessions.push(opSession);
          }

          for (const [itemId, itemSession] of currentItemSessions) {
            await endItemSession(itemSession, endState);
            backfilledSessions.itemSessions.push(itemSession);
          }
        }

        if (currentFaultSession) {
          const endState = states[states.length - 1];
          currentFaultSession.timestamps.end = recordTimestamp(endState);
          currentFaultSession.endState = endState;
          
          const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
          const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
          const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
          const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;

          currentFaultSession.faulttime = Math.round(faulttime);
          currentFaultSession.workTimeMissed = Math.round(faulttime * activeStations);
          currentFaultSession.activeStations = activeStations;

          backfilledSessions.faultSessions.push(currentFaultSession);
        }

        // Step 8: Assign counts to sessions
        for (const count of counts) {
          const countTime = recordTimestamp(count);
          let assignedToMachineSession = false;
          let assignedToOperatorSession = false;
          let assignedToItemSession = false;
          
          // Find which machine session this count belongs to
          for (const session of backfilledSessions.machineSessions) {
            if (session.machine.serial !== serialNum) continue;
            
            const sessionStart = session.timestamps.start;
            const sessionEnd = session.timestamps.end || dayEnd;
            
            if (countTime >= sessionStart && countTime <= sessionEnd) {
              if (count.misfeed) {
                session.misfeeds.push(count);
              } else {
                session.counts.push(count);
              }
              assignedToMachineSession = true;
              break;
            }
          }

          // Assign to operator session (one count per operator session)
          if (assignedToMachineSession) {
            for (const session of backfilledSessions.operatorSessions) {
              if (session.machine.serial !== serialNum) continue;
              if (session.operator.id !== count.operator?.id) continue;
              
              const sessionStart = session.timestamps.start;
              const sessionEnd = session.timestamps.end || dayEnd;
              
              if (countTime >= sessionStart && countTime <= sessionEnd) {
                if (count.misfeed) {
                  session.misfeeds.push(count);
                } else {
                  session.counts.push(count);
                }
                assignedToOperatorSession = true;
                break;
              }
            }
          }

          // Assign to item session (one count per item session)
          if (assignedToMachineSession) {
            for (const session of backfilledSessions.itemSessions) {
              if (session.machine.serial !== serialNum) continue;
              if (session.item.id !== count.item?.id) continue;
              
              const sessionStart = session.timestamps.start;
              const sessionEnd = session.timestamps.end || dayEnd;
              
              if (countTime >= sessionStart && countTime <= sessionEnd) {
                if (count.misfeed) {
                  session.misfeeds.push(count);
                } else {
                  session.counts.push(count);
                }
                assignedToItemSession = true;
                break;
              }
            }
          }
        }
      }

      // Step 9: Insert sessions into database
      let insertedCounts = {
        machineSessions: 0,
        operatorSessions: 0,
        itemSessions: 0,
        faultSessions: 0
      };

      // Insert only new sessions (skip machines that already have sessions)
      if (backfilledSessions.machineSessions.length > 0) {
        const result = await machineSessionColl.insertMany(backfilledSessions.machineSessions);
        insertedCounts.machineSessions = result.insertedCount;
        logger.info(`Inserted ${result.insertedCount} machine sessions`);
      }

      if (backfilledSessions.operatorSessions.length > 0) {
        const result = await operatorSessionColl.insertMany(backfilledSessions.operatorSessions);
        insertedCounts.operatorSessions = result.insertedCount;
        logger.info(`Inserted ${result.insertedCount} operator sessions`);
      }

      if (backfilledSessions.itemSessions.length > 0) {
        const result = await itemSessionColl.insertMany(backfilledSessions.itemSessions);
        insertedCounts.itemSessions = result.insertedCount;
        logger.info(`Inserted ${result.insertedCount} item sessions`);
      }

      if (backfilledSessions.faultSessions.length > 0) {
        const result = await faultSessionColl.insertMany(backfilledSessions.faultSessions);
        insertedCounts.faultSessions = result.insertedCount;
        logger.info(`Inserted ${result.insertedCount} fault sessions`);
      }

      // Step 10: Check for gaps (sessions missing after this date)
      const nextDay = inputDate.plus({ days: 1 }).startOf('day').toJSDate();
      const now = new Date();
      
      let gapEndDate = null;
      let currentCheckDate = nextDay;
      
      while (currentCheckDate < now) {
        const checkDayEnd = DateTime.fromJSDate(currentCheckDate).endOf('day').toJSDate();
        
        const sessionsExist = await machineSessionColl.findOne({
          'timestamps.start': { $gte: currentCheckDate, $lte: checkDayEnd }
        });
        
        if (sessionsExist) {
          break; // Found sessions, gap ends
        }
        
        gapEndDate = currentCheckDate;
        currentCheckDate = DateTime.fromJSDate(currentCheckDate).plus({ days: 1 }).startOf('day').toJSDate();
      }

      res.json({
        success: true,
        date: date,
        overwriteEnabled: allowOverwrite,
        backfilled: {
          counts: insertedCounts,
          sessions: {
            machineSessions: backfilledSessions.machineSessions,
            operatorSessions: backfilledSessions.operatorSessions,
            itemSessions: backfilledSessions.itemSessions,
            faultSessions: backfilledSessions.faultSessions
          }
        },
        summary: {
          statesProcessed: allStates.length,
          countsProcessed: allCounts.length,
          machinesTotal: Object.keys(statesByMachine).length,
          machinesProcessed: Object.keys(statesByMachine).length - skippedMachines.length,
          machinesSkipped: skippedMachines.length,
          totalSessionsCreated: insertedCounts.machineSessions + insertedCounts.operatorSessions + insertedCounts.itemSessions + insertedCounts.faultSessions
        },
        skipped: skippedMachines,
        existing: totalExisting > 0 ? {
          machineSessions: existingMachineSessions.length,
          operatorSessions: existingOperatorSessions.length,
          itemSessions: existingItemSessions.length,
          faultSessions: existingFaultSessions.length,
          total: totalExisting
        } : null,
        gap: gapEndDate ? {
          message: `Sessions are missing from ${date} until ${DateTime.fromJSDate(gapEndDate).toISODate()}`,
          startDate: date,
          endDate: DateTime.fromJSDate(gapEndDate).toISODate()
        } : null
      });
    } catch (error) {
      logger.error(`Error in ${req.method} ${req.url}:`, error);

      res
        .status(500)
        .json({ error: "Failed to backfill sessions", details: error.message });
    }
  });

  router.post("/backfill-totals", async (req, res) => {
    try {
      // Step 1: Parse and validate input date
      // Accept query parameters on POST for existing maintenance scripts.
      const date = req.body?.date ?? req.query.date;
      const overwrite = req.body?.overwrite ?? req.query.overwrite;
      
      if (!date) {
        return res.status(400).json({ error: "Date parameter is required (format: YYYY-MM-DD)" });
      }

      const inputDate = typeof date === 'string'
        ? DateTime.fromISO(date, { zone: 'America/Chicago' })
        : DateTime.invalid('Date must be a string');
      if (!inputDate.isValid) {
        return res.status(400).json({ error: "Invalid date format. Use YYYY-MM-DD" });
      }

      const allowOverwrite = overwrite === true || overwrite === 'true';

      // Calculate day boundaries
      const dayStart = inputDate.startOf('day').toJSDate();
      const dayEnd = inputDate.endOf('day').toJSDate();

      logger.info(`Backfilling daily totals for ${date} (${dayStart.toISOString()} to ${dayEnd.toISOString()}) - Overwrite: ${allowOverwrite}`);

      // Step 2: Get collection references
      const machineSessionColl = db.collection('machine-session');
      const operatorSessionColl = db.collection('operator-session');
      const itemSessionColl = db.collection('item-session');
      const faultSessionColl = db.collection('fault-session');
      const totalsDailyColl = db.collection('totals-daily');
      
      // Step 3: Check for existing sessions
      logger.info(`Checking for existing sessions on ${date}...`);
      
      const [machineSessions, operatorSessions, itemSessions, faultSessions] = await Promise.all([
        machineSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        operatorSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        itemSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
        faultSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray()
      ]);

      const totalSessions = machineSessions.length + operatorSessions.length + itemSessions.length + faultSessions.length;
      let sessionBackfillTriggered = false;

      logger.info(`Found ${totalSessions} existing sessions (${machineSessions.length} machine, ${operatorSessions.length} operator, ${itemSessions.length} item, ${faultSessions.length} fault)`);

      // Step 4: If no sessions found, trigger session backfill automatically
      if (totalSessions === 0) {
        logger.warn(`⚠️ No sessions found for ${date}. Triggering automatic session backfill...`);
        sessionBackfillTriggered = true;

        // Query state and count collections
        const stateColl = db.collection('state');
        const countColl = db.collection('count');

        const allStates = await stateColl.find({
          "timestamps.create": { $gte: dayStart, $lte: dayEnd }
        }).sort({ "timestamps.create": 1 }).toArray();

        const allCounts = await countColl.find({
          "timestamps.create": { $gte: dayStart, $lte: dayEnd }
        }).sort({ "timestamps.create": 1 }).toArray();

        if (allStates.length === 0) {
          return res.status(404).json({ 
            error: "No state records found for this date. Cannot backfill sessions or totals.",
            date: date
          });
        }

        logger.info(`📊 Found ${allStates.length} state records and ${allCounts.length} count records`);
        logger.info(`🔄 Running session backfill logic...`);

        // Execute session backfill logic (reuse from /backfill route)
        const statesByMachine = {};
        for (const state of allStates) {
          const serial = state.machine?.serial;
          if (!serial) continue;
          
          if (!statesByMachine[serial]) {
            statesByMachine[serial] = {
              machine: state.machine,
              states: []
            };
          }
          statesByMachine[serial].states.push(state);
        }

        const countsByMachine = {};
        for (const count of allCounts) {
          const serial = count.machine?.serial;
          if (!serial) continue;
          
          if (!countsByMachine[serial]) {
            countsByMachine[serial] = [];
          }
          countsByMachine[serial].push(count);
        }

        const backfilledSessions = {
          machineSessions: [],
          operatorSessions: [],
          itemSessions: [],
          faultSessions: []
        };

        // Process each machine (simplified version - reusing session backfill logic)
        for (const [serial, machineData] of Object.entries(statesByMachine)) {
          const serialNum = parseInt(serial);
          const states = machineData.states;
          const counts = countsByMachine[serial] || [];

          let currentMachineSession = null;
          let currentOperatorSessions = new Map();
          let currentItemSessions = new Map();
          let currentFaultSession = null;

          for (let i = 0; i < states.length; i++) {
            const state = states[i];
            const statusCode = state.status?.code;

            if (isRunning(statusCode)) {
              if (!currentMachineSession) {
                const itemsInProgram = extractItemsArray(state.program?.items);
                const uniqueItemIds = [...new Set(itemsInProgram.map(it => it.id).filter(id => id && id > 0))];
                
                const itemsWithDetails = await Promise.all(
                  uniqueItemIds.map(id => getItemDetails(db, id))
                );

                const operatorsWithNames = await Promise.all(
                  (state.operators || [])
                    .filter(op => op.id !== -1)
                    .map(async (op) => ({
                      id: op.id,
                      name: await getOperatorName(db, op.id),
                      station: op.station
                    }))
                );

                currentMachineSession = {
                  timestamps: { start: recordTimestamp(state) },
                  counts: [],
                  misfeeds: [],
                  states: [state],
                  items: itemsWithDetails,
                  operators: operatorsWithNames,
                  startState: state,
                  machine: state.machine,
                  program: {
                    mode: state.program?.mode || "smallPiece",
                    programNumber: state.program?.programNumber || 1,
                    batchNumber: state.program?.batchNumber || 0,
                    accountNumber: state.program?.accountNumber || 0,
                    speed: state.program?.speed || 0,
                    stations: state.program?.stations || 0
                  },
                  totalByItem: itemsWithDetails.map(() => 0),
                  timeCreditByItem: itemsWithDetails.map(() => 0)
                };

                for (const op of operatorsWithNames) {
                  const opSession = {
                    timestamps: { start: recordTimestamp(state) },
                    counts: [],
                    misfeeds: [],
                    states: [state],
                    items: itemsWithDetails,
                    operator: op,
                    startState: state,
                    machine: state.machine,
                    program: currentMachineSession.program,
                    runtime: 0,
                    workTime: 0,
                    totalCount: 0,
                    misfeedCount: 0,
                    totalCountByItem: itemsWithDetails.map(() => 0),
                    timeCreditByItem: itemsWithDetails.map(() => 0),
                    totalTimeCredit: 0
                  };
                  currentOperatorSessions.set(op.id, opSession);
                }

                for (const item of itemsWithDetails) {
                  const itemSession = {
                    timestamps: { start: recordTimestamp(state) },
                    counts: [],
                    misfeeds: [],
                    states: [state],
                    item: item,
                    operators: operatorsWithNames,
                    startState: state,
                    machine: state.machine,
                    program: currentMachineSession.program,
                    activeStations: operatorsWithNames.length,
                    runtime: 0,
                    workTime: 0,
                    totalCount: 0,
                    misfeedCount: 0,
                    totalTimeCredit: 0
                  };
                  currentItemSessions.set(item.id, itemSession);
                }
              } else {
                currentMachineSession.states.push(state);
                currentOperatorSessions.forEach(opSession => opSession.states.push(state));
                currentItemSessions.forEach(itemSession => itemSession.states.push(state));
              }

              if (currentFaultSession) {
                currentFaultSession.timestamps.end = recordTimestamp(state);
                currentFaultSession.endState = state;
                currentFaultSession.states.push(state);

                const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
                const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
                const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
                const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;

                currentFaultSession.faulttime = Math.round(faulttime);
                currentFaultSession.workTimeMissed = Math.round(faulttime * activeStations);
                currentFaultSession.activeStations = activeStations;

                backfilledSessions.faultSessions.push(currentFaultSession);
                currentFaultSession = null;
              }
            } 
            else if (isFault(statusCode)) {
              if (currentMachineSession) {
                await endMachineSession(currentMachineSession, state);
                backfilledSessions.machineSessions.push(currentMachineSession);
                
                for (const [opId, opSession] of currentOperatorSessions) {
                  await endOperatorSession(opSession, state);
                  backfilledSessions.operatorSessions.push(opSession);
                }
                currentOperatorSessions.clear();

                for (const [itemId, itemSession] of currentItemSessions) {
                  await endItemSession(itemSession, state);
                  backfilledSessions.itemSessions.push(itemSession);
                }
                currentItemSessions.clear();

                currentMachineSession = null;
              }

              if (!currentFaultSession) {
                const itemsInProgram = extractItemsArray(state.program?.items);
                const uniqueItemIds = [...new Set(itemsInProgram.map(it => it.id).filter(id => id && id > 0))];
                
                const itemsWithDetails = await Promise.all(
                  uniqueItemIds.map(id => getItemDetails(db, id))
                );

                const operatorsWithNames = await Promise.all(
                  (state.operators || [])
                    .filter(op => op.id !== -1)
                    .map(async (op) => ({
                      id: op.id,
                      name: await getOperatorName(db, op.id),
                      station: op.station
                    }))
                );

                currentFaultSession = {
                  timestamps: { start: recordTimestamp(state) },
                  items: itemsWithDetails,
                  operators: operatorsWithNames,
                  states: [state],
                  startState: state,
                  machine: state.machine,
                  program: {
                    mode: state.program?.mode || "smallPiece",
                    programNumber: state.program?.programNumber || 1,
                    batchNumber: state.program?.batchNumber || 0,
                    accountNumber: state.program?.accountNumber || 0,
                    speed: state.program?.speed || 0,
                    stations: state.program?.stations || 0
                  },
                  activeStations: operatorsWithNames.length
                };
              } else {
                currentFaultSession.states.push(state);
              }
            }
            else if (isPaused(statusCode)) {
              if (currentMachineSession) {
                await endMachineSession(currentMachineSession, state);
                backfilledSessions.machineSessions.push(currentMachineSession);
                
                for (const [opId, opSession] of currentOperatorSessions) {
                  await endOperatorSession(opSession, state);
                  backfilledSessions.operatorSessions.push(opSession);
                }
                currentOperatorSessions.clear();

                for (const [itemId, itemSession] of currentItemSessions) {
                  await endItemSession(itemSession, state);
                  backfilledSessions.itemSessions.push(itemSession);
                }
                currentItemSessions.clear();

                currentMachineSession = null;
              }

              if (currentFaultSession) {
                currentFaultSession.timestamps.end = recordTimestamp(state);
                currentFaultSession.endState = state;
                currentFaultSession.states.push(state);

                const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
                const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
                const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
                const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;

                currentFaultSession.faulttime = Math.round(faulttime);
                currentFaultSession.workTimeMissed = Math.round(faulttime * activeStations);
                currentFaultSession.activeStations = activeStations;

                backfilledSessions.faultSessions.push(currentFaultSession);
                currentFaultSession = null;
              }
            }
          }

          if (currentMachineSession) {
            const endState = states[states.length - 1];
            await endMachineSession(currentMachineSession, endState);
            backfilledSessions.machineSessions.push(currentMachineSession);

            for (const [opId, opSession] of currentOperatorSessions) {
              await endOperatorSession(opSession, endState);
              backfilledSessions.operatorSessions.push(opSession);
            }

            for (const [itemId, itemSession] of currentItemSessions) {
              await endItemSession(itemSession, endState);
              backfilledSessions.itemSessions.push(itemSession);
            }
          }

          if (currentFaultSession) {
            const endState = states[states.length - 1];
            currentFaultSession.timestamps.end = recordTimestamp(endState);
            currentFaultSession.endState = endState;
            
            const faultStart = DateTime.fromJSDate(currentFaultSession.timestamps.start);
            const faultEnd = DateTime.fromJSDate(currentFaultSession.timestamps.end);
            const faulttime = faultEnd.diff(faultStart, 'seconds').seconds;
            const activeStations = Array.isArray(currentFaultSession.operators) ? currentFaultSession.operators.length : 0;

            currentFaultSession.faulttime = Math.round(faulttime);
            currentFaultSession.workTimeMissed = Math.round(faulttime * activeStations);
            currentFaultSession.activeStations = activeStations;

            backfilledSessions.faultSessions.push(currentFaultSession);
          }

          // Assign counts to sessions
          for (const count of counts) {
            const countTime = recordTimestamp(count);
            
            for (const session of backfilledSessions.machineSessions) {
              if (session.machine.serial !== serialNum) continue;
              
              const sessionStart = session.timestamps.start;
              const sessionEnd = session.timestamps.end || dayEnd;
              
              if (countTime >= sessionStart && countTime <= sessionEnd) {
                if (count.misfeed) {
                  session.misfeeds.push(count);
                } else {
                  session.counts.push(count);
                }
                break;
              }
            }

            for (const session of backfilledSessions.operatorSessions) {
              if (session.machine.serial !== serialNum) continue;
              if (session.operator.id !== count.operator?.id) continue;
              
              const sessionStart = session.timestamps.start;
              const sessionEnd = session.timestamps.end || dayEnd;
              
              if (countTime >= sessionStart && countTime <= sessionEnd) {
                if (count.misfeed) {
                  session.misfeeds.push(count);
                } else {
                  session.counts.push(count);
                }
                break;
              }
            }

            for (const session of backfilledSessions.itemSessions) {
              if (session.machine.serial !== serialNum) continue;
              if (session.item.id !== count.item?.id) continue;
              
              const sessionStart = session.timestamps.start;
              const sessionEnd = session.timestamps.end || dayEnd;
              
              if (countTime >= sessionStart && countTime <= sessionEnd) {
                if (count.misfeed) {
                  session.misfeeds.push(count);
                } else {
                  session.counts.push(count);
                }
                break;
              }
            }
          }
        }

        // Insert sessions into database
        if (backfilledSessions.machineSessions.length > 0) {
          await machineSessionColl.insertMany(backfilledSessions.machineSessions);
          logger.info(`✅ Inserted ${backfilledSessions.machineSessions.length} machine sessions`);
        }

        if (backfilledSessions.operatorSessions.length > 0) {
          await operatorSessionColl.insertMany(backfilledSessions.operatorSessions);
          logger.info(`✅ Inserted ${backfilledSessions.operatorSessions.length} operator sessions`);
        }

        if (backfilledSessions.itemSessions.length > 0) {
          await itemSessionColl.insertMany(backfilledSessions.itemSessions);
          logger.info(`✅ Inserted ${backfilledSessions.itemSessions.length} item sessions`);
        }

        if (backfilledSessions.faultSessions.length > 0) {
          await faultSessionColl.insertMany(backfilledSessions.faultSessions);
          logger.info(`✅ Inserted ${backfilledSessions.faultSessions.length} fault sessions`);
        }

        logger.info(`✅ Session backfill complete. Requerying sessions...`);

        // Reload sessions after backfill
        const [newMachineSessions, newOperatorSessions, newItemSessions, newFaultSessions] = await Promise.all([
          machineSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
          operatorSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
          itemSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray(),
          faultSessionColl.find({ 'timestamps.start': { $gte: dayStart, $lte: dayEnd } }).toArray()
        ]);

        // Update session arrays with newly created sessions
        machineSessions.length = 0;
        machineSessions.push(...newMachineSessions);
        operatorSessions.length = 0;
        operatorSessions.push(...newOperatorSessions);
        itemSessions.length = 0;
        itemSessions.push(...newItemSessions);
        faultSessions.length = 0;
        faultSessions.push(...newFaultSessions);

        const newTotalSessions = machineSessions.length + operatorSessions.length + itemSessions.length + faultSessions.length;
        logger.info(`📊 Requery complete: ${newTotalSessions} total sessions available`);

        if (newTotalSessions === 0) {
          return res.status(404).json({ 
            error: "Session backfill completed but no sessions were created. Check state/count data.",
            date: date,
            sessionBackfillTriggered: true
          });
        }
      }

      // Step 5: Load and group sessions by machine
      logger.info(`📦 Processing ${machineSessions.length} machine sessions for daily totals calculation...`);

      // Group sessions by machine serial
      const sessionsByMachine = new Map();
      
      for (const session of machineSessions) {
        const serial = session.machine?.serial;
        if (!serial) continue;
        
        if (!sessionsByMachine.has(serial)) {
          sessionsByMachine.set(serial, {
            machineName: session.machine?.name || `Machine ${serial}`,
            machineSessions: [],
            faultSessions: [],
            operatorSessionsMap: new Map(),
            itemSessionsMap: new Map()
          });
        }
        
        sessionsByMachine.get(serial).machineSessions.push(session);
      }

      // Add fault sessions
      for (const session of faultSessions) {
        const serial = session.machine?.serial;
        if (!serial || !sessionsByMachine.has(serial)) continue;
        sessionsByMachine.get(serial).faultSessions.push(session);
      }

      // Add operator sessions (grouped by operator ID)
      for (const session of operatorSessions) {
        const serial = session.machine?.serial;
        const operatorId = session.operator?.id;
        if (!serial || !operatorId || !sessionsByMachine.has(serial)) continue;
        
        const machineData = sessionsByMachine.get(serial);
        if (!machineData.operatorSessionsMap.has(operatorId)) {
          machineData.operatorSessionsMap.set(operatorId, []);
        }
        machineData.operatorSessionsMap.get(operatorId).push(session);
      }

      // Add item sessions (grouped by item ID)
      for (const session of itemSessions) {
        const serial = session.machine?.serial;
        const itemId = session.item?.id;
        if (!serial || !itemId || !sessionsByMachine.has(serial)) continue;
        
        const machineData = sessionsByMachine.get(serial);
        if (!machineData.itemSessionsMap.has(itemId)) {
          machineData.itemSessionsMap.set(itemId, []);
        }
        machineData.itemSessionsMap.get(itemId).push(session);
      }

      logger.info(`🏭 Processing ${sessionsByMachine.size} machines`);

      // Step 6: Calculate daily totals for each machine
      const dailyTotals = [];
      let totalCounts = {
        machineTotals: 0,
        operatorMachineTotals: 0,
        machineItemTotals: 0,
        itemTotals: 0,
        operatorItemTotals: 0
      };

      for (const [machineSerial, machineData] of sessionsByMachine.entries()) {
        logger.info(`⚙️ Processing machine ${machineSerial} (${machineData.machineName})`);

        // 1. Build machine daily total
        const machineDailyTotal = buildMachineDailyTotal({
          machineSerial,
          machineName: machineData.machineName,
          machineSessions: machineData.machineSessions,
          faultSessions: machineData.faultSessions,
          queryStart: dayStart,
          queryEnd: dayEnd
        });
        
        if (machineDailyTotal) {
          dailyTotals.push(machineDailyTotal);
          totalCounts.machineTotals++;
        }

        // 2. Build operator-machine daily totals
        for (const [operatorId, sessions] of machineData.operatorSessionsMap.entries()) {
          if (sessions.length === 0) continue;
          
          const operatorName = sessions[0]?.operator?.name || `Operator ${operatorId}`;
          
          const operatorDailyTotal = buildOperatorMachineDailyTotal({
            operatorId,
            operatorName,
            machineSerial,
            machineName: machineData.machineName,
            operatorSessions: sessions,
            queryStart: dayStart,
            queryEnd: dayEnd
          });
          
          if (operatorDailyTotal) {
            dailyTotals.push(operatorDailyTotal);
            totalCounts.operatorMachineTotals++;
          }
        }

        // 3. Build item-machine daily totals
        for (const [itemId, sessions] of machineData.itemSessionsMap.entries()) {
          if (sessions.length === 0) continue;
          
          const itemName = sessions[0]?.item?.name || `Item ${itemId}`;
          
          const itemDailyTotal = buildItemMachineDailyTotal({
            itemId,
            itemName,
            machineSerial,
            machineName: machineData.machineName,
            itemSessions: sessions,
            queryStart: dayStart,
            queryEnd: dayEnd
          });
          
          if (itemDailyTotal) {
            dailyTotals.push(itemDailyTotal);
            totalCounts.machineItemTotals++;
          }
        }

        // 4. Build plant-wide item daily totals (aggregated across machines via atomic $inc)
        for (const [itemId, sessions] of machineData.itemSessionsMap.entries()) {
          if (sessions.length === 0) continue;
          
          const itemName = sessions[0]?.item?.name || `Item ${itemId}`;
          const itemStandard = sessions[0]?.item?.standard || 0;
          
          const itemTotal = buildItemDailyTotal({
            itemId,
            itemName,
            itemStandard,
            machineSerial,
            itemSessions: sessions,
            queryStart: dayStart,
            queryEnd: dayEnd,
            source: 'backfill'
          });
          
          if (itemTotal) {
            dailyTotals.push(itemTotal);
            totalCounts.itemTotals++;
          }
        }

        // 5. Build operator-item daily totals
        for (const [operatorId, sessions] of machineData.operatorSessionsMap.entries()) {
          if (sessions.length === 0) continue;
          
          const operatorName = sessions[0]?.operator?.name || `Operator ${operatorId}`;
          
          // Collect all unique items this operator worked on
          const uniqueItems = new Map();
          
          for (const session of sessions) {
            if (!session.items || session.items.length === 0) continue;
            
            for (const item of session.items) {
              if (!uniqueItems.has(item.id)) {
                uniqueItems.set(item.id, item.name || `Item ${item.id}`);
              }
            }
          }
          
          // Build operator-item record for each unique item
          for (const [itemId, itemName] of uniqueItems.entries()) {
            const operatorItemTotal = buildOperatorItemDailyTotal({
              operatorId,
              operatorName,
              itemId,
              itemName,
              machineSerial,
              machineName: machineData.machineName,
              operatorSessions: sessions,
              queryStart: dayStart,
              queryEnd: dayEnd,
              source: 'backfill'
            });
            
            if (operatorItemTotal) {
              dailyTotals.push(operatorItemTotal);
              totalCounts.operatorItemTotals++;
            }
          }
        }
      }

      logger.info(`📊 Built ${dailyTotals.length} daily total records`);
      logger.info(`   - ${totalCounts.machineTotals} machine totals`);
      logger.info(`   - ${totalCounts.operatorMachineTotals} operator-machine totals`);
      logger.info(`   - ${totalCounts.machineItemTotals} machine-item totals`);
      logger.info(`   - ${totalCounts.itemTotals} plant-wide item totals`);
      logger.info(`   - ${totalCounts.operatorItemTotals} operator-item totals`);

      // Step 7: Upsert daily totals to database
      const result = await upsertDailyTotalsToCache(db, dailyTotals);

      res.json({
        success: true,
        date: date,
        overwriteEnabled: allowOverwrite,
        sessionBackfillTriggered: sessionBackfillTriggered,
        sessionsFound: {
          machineSessions: machineSessions.length,
          operatorSessions: operatorSessions.length,
          itemSessions: itemSessions.length,
          faultSessions: faultSessions.length,
          total: machineSessions.length + operatorSessions.length + itemSessions.length + faultSessions.length
        },
        backfilledTotals: {
          machineTotals: totalCounts.machineTotals,
          operatorMachineTotals: totalCounts.operatorMachineTotals,
          machineItemTotals: totalCounts.machineItemTotals,
          itemTotals: totalCounts.itemTotals,
          operatorItemTotals: totalCounts.operatorItemTotals,
          total: dailyTotals.length
        },
        databaseResult: {
          upsertedCount: result.upsertedCount,
          modifiedCount: result.modifiedCount
        }
      });

    } catch (error) {
      logger.error(`Error in ${req.method} ${req.url}:`, error);

      res
        .status(500)
        .json({ error: "Failed to backfill daily totals", details: error.message });
    }
  });

  // Environment variables route
  router.get("/env", (req, res) => {
    try {
      res.json(process.env);
    } catch (error) {
      logger.error(`Error retrieving environment variables:`, error);
      res.status(500).json({ error: "Failed to retrieve environment variables" });
    }
  });

  router.get("/reboot/status", requireRoot, (req, res) => {
    const platform = os.platform();
    const status = platform === "linux"
      ? rebootScheduler.getStatus()
      : { scheduled: false, remainingSeconds: 0 };

    return res.json({
      success: true,
      available: platform === "linux",
      platform,
      ...status
    });
  });

  router.post("/reboot", requireRoot, async (req, res) => {
    const platform = os.platform();

    if (platform !== "linux") {
      return res.json({
        success: false,
        available: false,
        platform,
        message: `Server reboot is unavailable on ${platform}.`
      });
    }

    if (datafeedRestartInProgress) {
      return res.status(409).json({ success: false, error: "A Datafeed API restart is already in progress." });
    }

    try {
      const status = await rebootScheduler.schedule();
      logger.warn(`Level 0 user scheduled server reboot in ${REBOOT_DELAY_SECONDS} seconds from web utilities route.`);

      return res.json({
        success: true,
        available: true,
        platform,
        scheduled: true,
        scheduledForSeconds: REBOOT_DELAY_SECONDS,
        ...status,
        message: `Server reboot has been scheduled for ${REBOOT_DELAY_SECONDS} seconds from now.`
      });
    } catch (error) {
      if (error.code === "REBOOT_ALREADY_SCHEDULED") {
        return res.status(409).json({
          success: false,
          available: true,
          platform,
          ...rebootScheduler.getStatus(),
          error: error.message
        });
      }

      logger.error("Failed to schedule server reboot:", error);
      return res.status(500).json({
        success: false,
        available: true,
        platform,
        error: "Failed to schedule server reboot",
        details: error.message
      });
    }
  });

  router.post("/datafeed/restart", requireRoot, async (req, res) => {
    if (os.platform() !== "linux") {
      return res.status(501).json({ success: false, error: "Datafeed API restart is available only on Linux." });
    }

    if (datafeedRestartInProgress || rebootScheduler.getStatus().scheduled) {
      return res.status(409).json({ success: false, error: "A Datafeed API restart or server reboot is already in progress." });
    }

    datafeedRestartInProgress = true;
    try {
      await runCommand("sudo", ["-n", "/usr/bin/systemctl", "restart", DATAFEED_UNIT]);
      logger.warn("Level 0 user restarted the Datafeed API from web utilities.");
      return res.json({ success: true, message: "Datafeed API restarted." });
    } catch (error) {
      const stderr = String(error.stderr || "").trim();
      logger.error(`Could not confirm Datafeed API restart (exit ${error.code ?? "unknown"}): ${stderr || error.message}`);
      return res.status(500).json({ success: false, error: describeDatafeedRestartError(error) });
    } finally {
      datafeedRestartInProgress = false;
    }
  });

  router.get("/logs/nodejs/storage", requireRoot, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      return res.json(await readNodeLogStorage(CHITRAC_LOGS_PATH));
    } catch (error) {
      logger.error("Failed to read Node.js log storage:", error);
      return res.status(500).json({ error: "Log storage information is unavailable." });
    }
  });

  router.post("/logs/delete-old-nodejs", requireRoot, async (req, res) => {
    try {
      const result = await deleteNodeLogsOnOrBefore(req.body?.date);

      if (result.failedFiles.length) {
        logger.error("Failed to delete one or more Node.js log files.", result);
        return res.status(500).json({
          ...result,
          error: "Failed to delete one or more Node.js log files"
        });
      }

      logger.warn("Level 0 user deleted old Node.js logs from web utilities route.", {
        cutoffDate: result.cutoffDate,
        oldestLogDate: result.oldestLogDate,
        deletedCount: result.deletedCount,
        logPath: result.logPath
      });

      return res.json({
        ...result,
        message: `Deleted ${result.deletedCount} Node.js log file${result.deletedCount === 1 ? "" : "s"}.`
      });
    } catch (error) {
      logger.error("Failed to delete old Node.js logs:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to delete old Node.js logs",
        details: error.message
      });
    }
  });

  router.get("/export/config", requireRoot, async (req, res) => {
    try {
      const includeIds = String(req.query.includeIds || "").toLowerCase() === "true";
      const exportedConfig = await exportConfigCollections(db, config, { includeIds });
      const collectionCounts = Object.fromEntries(
        Object.entries(exportedConfig.collections).map(([name, documents]) => [name, documents.length])
      );

      logger.info("Level 0 user exported configuration collections.", {
        includeIds,
        collectionCounts,
      });

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${configExportFilename()}"`);
      return res.send(JSON.stringify(exportedConfig, null, 2));
    } catch (error) {
      logger.error("Failed to export configuration collections:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to export configuration collections",
        details: error.message,
      });
    }
  });

  router.get("/export/config/:collectionName", requireRoot, async (req, res) => {
    const collectionName = req.params.collectionName;

    try {
      const includeIds = String(req.query.includeIds || "").toLowerCase() === "true";
      const documents = await exportConfigCollection(db, config, collectionName, { includeIds });

      logger.info("Level 0 user exported a configuration collection.", {
        collectionName,
        includeIds,
        documentCount: documents.length,
      });

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${configCollectionExportFilename(collectionName)}"`
      );
      return res.send(JSON.stringify(documents, null, 2));
    } catch (error) {
      if (error.code === "INVALID_CONFIG_COLLECTION") {
        return res.status(400).json({
          success: false,
          error: error.message,
        });
      }

      logger.error(`Failed to export configuration collection ${collectionName}:`, error);
      return res.status(500).json({
        success: false,
        error: "Failed to export configuration collection",
        details: error.message,
      });
    }
  });

  router.post("/reboot/cancel", requireRoot, async (req, res) => {
    const platform = os.platform();

    if (platform !== "linux") {
      return res.json({
        success: false,
        available: false,
        platform,
        scheduled: false,
        message: `Server reboot cancellation is unavailable on ${platform}.`
      });
    }

    try {
      const cancellation = await rebootScheduler.cancel();
      if (!cancellation) {
        return res.status(409).json({
          success: false,
          available: true,
          platform,
          scheduled: false,
          error: "There is no scheduled server reboot to cancel."
        });
      }

      logger.warn("Level 0 user cancelled the scheduled server reboot from web utilities route.");
      return res.json({
        success: true,
        available: true,
        platform,
        scheduled: false,
        cancelled: true,
        message: "The scheduled server reboot has been cancelled."
      });
    } catch (error) {
      logger.error("Failed to cancel scheduled server reboot:", error);
      return res.status(500).json({
        success: false,
        available: true,
        platform,
        ...rebootScheduler.getStatus(),
        error: "Failed to cancel scheduled server reboot",
        details: error.details || error.message
      });
    }
  });

  router.get("/backup/mongodb-usb", requireRoot, handleMongoUsbBackupRequest);
  router.post("/backup/mongodb-usb", requireRoot, handleMongoUsbBackupRequest);

  // UI settings route (no auth required - public configuration)
  router.get("/settings", (req, res) => {
    try {
      res.json({
        enableApiTokenCheck: config.enableApiTokenCheck,
        showErrorModals: config.showErrorModals,
        defaultTheme: config.defaultTheme,
        systemName: config.systemName,
        httpsEnabled: config.httpsEnabled,
        dashboardTimeframe: config.dashboardTimeframe || 'current',
        machinePphDisplayMode: config.machinePphDisplayMode || 'perMachine',
        percentBreakpoints: config.percentBreakpoints ? { ...config.percentBreakpoints } : undefined,
        oePercentBreakpoints: config.oePercentBreakpoints ? { ...config.oePercentBreakpoints } : undefined,
        mobileDashboardLayouts: config.systemPreferences?.mobileDashboardLayouts || {},
        dashboardLayouts: config.systemPreferences?.dashboardLayouts
          ? JSON.parse(JSON.stringify(config.systemPreferences.dashboardLayouts))
          : {}
      });
    } catch (error) {
      logger.error(`Error retrieving settings:`, error);
      res.status(500).json({ error: "Failed to retrieve settings" });
    }
  });

  // Server logs route - fetch logs from api-http collection
  const { fetchServerLogs, getServerLogsCount, isServerLogFilter } = require("../../utils/serverLogs");
  
  router.get("/server-logs", async (req, res) => {
    try {
      const logDb = server.logDb;
      
      if (!logDb) {
        return res.status(500).json({ error: "Logging database not available" });
      }

      // Parse query parameters
      const start = req.query.start ? new Date(req.query.start) : null;
      const end = req.query.end ? new Date(req.query.end) : null;
      const level = req.query.level || null;
      const { service, filter } = req.query;
      if (filter !== undefined && !isServerLogFilter(filter)) {
        return res.status(400).json({ error: 'Invalid server logs filter' });
      }
      if (service !== undefined && (typeof service !== 'string' || !/^[a-z0-9-]{1,64}$/.test(service))) {
        return res.status(400).json({ error: 'Invalid log service filter' });
      }
      const limit = parseInt(req.query.limit) || 100;
      const skip = parseInt(req.query.skip) || 0;

      // Validate limit (max 1000 to prevent performance issues)
      const safeLimit = Math.max(1, Math.min(limit, 1000));
      const safeSkip = Math.max(0, skip);

      const filters = { start, end, level, service, filter };
      const [logs, totalCount] = await Promise.all([
        fetchServerLogs(logDb, { ...filters, limit: safeLimit, skip: safeSkip }),
        getServerLogsCount(logDb, filters)
      ]);

      res.json({
        logs,
        pagination: {
          total: totalCount,
          limit: safeLimit,
          skip: safeSkip,
          hasMore: (safeSkip + safeLimit) < totalCount
        }
      });
    } catch (error) {
      logger.error(`Error in ${req.method} ${req.url}:`, error);
      res.status(500).json({ error: "Failed to fetch server logs", details: error.message });
    }
  });

  return router;
}
