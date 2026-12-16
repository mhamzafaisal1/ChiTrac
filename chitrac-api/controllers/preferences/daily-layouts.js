const { createLayoutStore, registerLayoutRoutes } = require('./dashboard-layouts');
const { sanitizeDailyLayout } = require('../../utils/dailyDashboardLayouts');

const daily = {
  dashboard: 'daily',
  sanitize: sanitizeDailyLayout,
  legacyPath: 'dashboardLayouts.experimentalDailyDashboard'
};

module.exports = {
  createDailyLayoutStore: dependencies => createLayoutStore(dependencies, daily),
  registerDailyLayoutRoutes: (router, dependencies) => registerLayoutRoutes(router, dependencies, daily)
};
