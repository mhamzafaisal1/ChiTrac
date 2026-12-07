/** Declare server-level variables */
const { createObservableServer } = require('./modules/observableServer');
const server = createObservableServer({});

/** Declare reqlib */
server.appRoot = require('app-root-path');

/** Load config */
const config = require('./modules/config');

const db = require('./modules/mongoConnector')(config);

if (!config.mongoLog?.connectionString || typeof config.mongoLog.connectionString !== 'string' || !config.mongoLog.connectionString.trim()) {
	throw new Error('MONGO_LOG_CONN_STRING is required');
}

const { createRequestLoggingMiddleware } = require('./modules/requestLogging');

/** Load MongoDB for logger connection */
const { MongoClient } = require('mongodb');
const https = require('https');
const certificates = require('./modules/certificates');

/** Declare the custom winston logger and create a blank instance */
const winston = require('./modules/logger');

const logClient = new MongoClient(config.mongoLog.connectionString.trim());
const logDb = logClient.db();
const logger = new winston(logDb);

server.config = config;
server.db = db;
server.logDb = logDb;
server.logger = logger;
/** Holds scheduled job handles (e.g. alpha testing job scheduler). */
server.scheduledJobs = {};
/** Holds active websocket connection sessions. */
server.clientSessions = [];
/** Holds in-memory cache payloads maintained by MongoDB watchers. */
server.cache = {
    today: {},
    currentShift: {},
    lastSevenDays: {},
    watchers: {}
};

server.defaults = require('./defaults');
const { ensureCollection: ensureDbCollection } = require('./modules/initializeConfigCollections');
const { startForConfigurationState, closeListeners } = require('./modules/startupMode');
const { readPendingSetup } = require('./modules/customConfigurationSetup');

const cookieParser = require('cookie-parser');
const bodyParser = require('body-parser');

/** Load Express and prep it for use */
const express = require('express');
const session = require('express-session');
const path = require('path');
const port = config.port; // ✅ Using .env PORT

function createApp() {
    const app = express();
    app.use(createRequestLoggingMiddleware(logger));
    app.use(require('compression')());
    return app;
}

function configureNormalMiddleware(app) {
    // The bootstrap probe has a predictable 404 without going through normal authentication.
    app.use('/api/init', (req, res) => res.set('Cache-Control', 'no-store').status(404).json({ code: 'INIT_MODE_UNAVAILABLE' }));
    app.use(cookieParser());
    const jsonParserDefault = bodyParser.json();
    const jsonParserLarge = bodyParser.json({ limit: '25mb' });
    app.use((req, res, next) => {
        if (req.path === '/api/reports/analytics/machine-report-email' && req.method === 'POST') {
            return jsonParserLarge(req, res, next);
        }
        return jsonParserDefault(req, res, next);
    });
    app.use(bodyParser.urlencoded({ extended: true }));
    app.use(allowCrossDomain);

    const passport = require('passport');
    require('./configuration/passport')(passport, server);
    server.passport = passport;
    server.xmlParser = require('./modules/xmlParser');

    const sessionOptions = {
        secret: config.jwtSecret,
        resave: true,
        saveUninitialized: true,
        cookie: {
            maxAge: config.userSessionExpirationMs
        }
    };

    const sessionMiddleware = session(sessionOptions);
    app.use((req, res, next) => {
        sessionOptions.cookie.maxAge = config.userSessionExpirationMs;
        return sessionMiddleware(req, res, next);
    });
    app.use(passport.initialize());
    app.use(passport.session());
    app.use(require('connect-flash')());
}

const allowCrossDomain = function(req, res, next) {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, Content-Length, X-Requested-With, X-Skip-Error-Modal');
    if (req.method === 'OPTIONS') {
        res.sendStatus(200);
    } else {
        next();
    }
};

/**** Initial Collection Setup */
async function ensureCollection(collectionName) {
    return ensureDbCollection(db, collectionName);
}

async function initializeRuntimeCollections() {
    const runtimeCollections = [
        config.itemSessionCollectionName,
        config.operatorSessionCollectionName,
        config.machineSessionCollectionName,
        config.countCollectionName,
        config.machineStateCollectionName,
        config.operatorStateCollectionName,
        config.maintenanceShiftCollectionName,
    ];

    for (const collectionName of runtimeCollections) {
        try {
            await ensureCollection(collectionName);
        } catch (error) {
            logger.error(`Failed to initialize ${collectionName}: ${error.toString()}`);
        }
    }

    logger.debug(`Initializing ${config.systemPreferencesCollectionName} collection...`);
    const systemPreferences = require('./modules/systemPreferences');
    await ensureCollection(config.systemPreferencesCollectionName);
    await systemPreferences.ensureSystemPreferences(db, config);
    logger.debug(`${config.systemPreferencesCollectionName} collection initialized!`);
}

function listen(app, mode) {
    const http = app.listen(port, () => logger.info(`ChiTracAPI (${mode}) listening on port ${port}`));
    let secure;
    if (config.httpsEnabled === true) {
        if (!certificates.certificateFilesExist(config)) {
            const { keyPath, certPath } = certificates.getCertificatePaths(config);
            logger.error(`HTTPS is enabled but certificate files were not found. Expected key: ${keyPath}, cert: ${certPath}`);
        } else {
            secure = https.createServer(certificates.loadHttpsCredentials(config), app);
            secure.listen(config.httpsPort, () => logger.info(`ChiTracAPI (${mode}) HTTPS listening on port ${config.httpsPort}`));
        }
    }
    return { http, secure };
}

async function startInitServer(app, emptyCollections) {
    // Honor existing listener preferences without migrating or creating documents in setup mode.
    const systemPreferences = require('./modules/systemPreferences');
    const preferences = await systemPreferences.getCollection(db, config)
        .findOne({ _id: systemPreferences.SINGLETON_ID });
    if (preferences) systemPreferences.applySystemPreferences(config, preferences);

    const createInitController = require('./controllers/init');
    const restart = () => {
        closeListeners([listeners.http, listeners.secure]).then(startServer).catch(handleStartupFailure);
    };
    app.use('/api/init', createInitController(server, restart));
    app.use('/api', (req, res) => res.status(503).json({ error: 'ChiTrac configuration needs setup.' }));

    const frontend = path.join(server.appRoot.path, 'ng/browser');
    app.use(express.static(frontend));
    app.get(['/ng', '/ng/*'], (req, res) => res.sendFile(path.join(frontend, 'index.html')));

    logger.info(`ChiTrac configuration needs setup: ${emptyCollections.join(', ')}`);
    const listeners = listen(app, 'setup');
}

async function startServer() {
    await startForConfigurationState({
        db,
        config,
        hasPendingSetup: readPendingSetup,
        startSetup: emptyCollections => startInitServer(createApp(), emptyCollections),
        startNormal: () => startNormalServer(createApp()),
    });
}

async function startNormalServer(app) {
    const { migratePreferenceCollections } = require('./modules/preferenceCollections');
    await migratePreferenceCollections(db, config, logger);
    await require('./modules/apiTokenControllers').migrateApiTokenControllerAccess(db, logger);

    const systemPreferences = require('./modules/systemPreferences');
    await systemPreferences.loadAndApplySystemPreferences(server);
    logger.info('System preferences loaded', {
        systemName: server.config.systemName,
        defaultTheme: server.config.defaultTheme,
        logLevel: server.config.logLevel,
        httpsEnabled: server.config.httpsEnabled,
        httpsEnabledSource: server.config.httpsEnabledSource,
        userSessionExpirationHours: server.config.userSessionExpirationHours,
        userPermissionsLevels: server.config.userPermissionsLevels
    });

    configureNormalMiddleware(app);

    const { createConfigurationSync } = require('./modules/configurationSync');
    Object.defineProperty(server, 'configurationSync', { value: createConfigurationSync(server), configurable: true });
    const routes = require('./routes');
    routes.init(app, server);

    await initializeRuntimeCollections();
    const { ensureAnalyticsIndexes } = require('./modules/analyticsIndexes');
    await ensureAnalyticsIndexes(db, config, logger);
    await server.configurationSync.start();
    await require('./controllers/reports/reportSubscription').registerSubscriptionsAtStartup(server)
        .catch(error => logger.error('[reportSubscription] startup registration failed:', error));
    const { DatafeedMinuteSync } = require('./modules/datafeedMinuteSync');
    let minuteRefreshTimer;
    const minuteSync = new DatafeedMinuteSync({ db, token: process.env.DATAFEED_SYNC_TOKEN, logger, onChange: () => {
        if (minuteRefreshTimer) return;
        minuteRefreshTimer = setTimeout(() => {
            minuteRefreshTimer = null;
            require('./modules/mongoWatchers').refreshProductionStatsCache(server, { liveOnly: true }).catch(error => logger.error(error.message));
        }, 2000);
    } });
    Object.defineProperty(server, 'minuteTotalsSync', { value: minuteSync, configurable: true });
    await minuteSync.start();
    if (process.env.CASCADE_MQTT_URL) {
        try {
            const { startCascadeMqttSubscriber } = require('./modules/cascadeMqtt');
            server.cascadeMqtt = startCascadeMqttSubscriber({ db, logger });
        } catch (error) {
            logger.error(`Cascade MQTT subscriber not started: ${error.message}`);
        }
    }
    const { http, secure } = listen(app, 'normal');
    const { startWebsocketServer } = require('./modules/websocketServer');
    server.websocketServer = startWebsocketServer(server, { httpServer: http, path: '/ws' });
    server.legacyWebsocketServer = startWebsocketServer(server);
    if (secure) {
        server.secureWebsocketServer = startWebsocketServer(server, { httpServer: secure, path: '/ws' });
    }

    const { startMongoWatchers } = require('./modules/mongoWatchers');
    startMongoWatchers(server)
        .then(() => {
            logger.info('Dashboard cache warmup completed');
        })
        .catch((error) => {
            logger.error(`Dashboard cache warmup failed: ${error.message}`);
        });
}

function handleStartupFailure(error) {
    logger.error(`Server startup failed: ${error.message}`);
    process.exit(1);
}

startServer().catch(handleStartupFailure);
