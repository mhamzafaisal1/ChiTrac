const Ajv = require('ajv');
const { problem } = require('./productionLayouts');

function dashboard(dashboard, cards, columns, toggleable) {
  const order = values => ({ type: 'array', uniqueItems: true, items: { enum: values } });
  const visibility = values => ({
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries(values.map(key => [key, { type: 'boolean' }]))
  });
  const properties = {
    summaryCardOrder: order(cards),
    summaryCardVisibility: visibility(cards),
    tableColumnOrder: order(columns),
    tableColumnVisibility: visibility(toggleable)
  };
  const schema = { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
  const validate = new Ajv().compile(schema);
  return {
    dashboard, schema, validate,
    sanitize(layout) {
      if (!validate(layout)) throw problem(400, 'Choose valid columns and infoboxes for the ' + dashboard + ' dashboard.');
      return layout;
    }
  };
}

const machine = dashboard('machine',
  [
    'Machines', 'Running', 'Paused Machines', 'Faulted',
    'Fault Time', 'Avg Fault Time', 'Offline', 'Run Time',
    'Avg Worked Time', 'Paused Time', 'Avg Paused Time', 'Down Time',
    'Avg Down Time', 'Idle/Paused Machines', 'Down Machines', 'Paused Operators',
    'Idle/Paused Operators', 'Down Operators', 'Total Count', 'Current Pace',
    'Shift', 'Projected Count (All Day)', 'Projected Count (Shift)', 'Avg Availability',
    'Avg Throughput', 'Avg Efficiency', 'Avg OEE'
  ],
  [
    'Status', 'Machine Name', 'Serial Number', 'Runtime',
    'Downtime', 'Paused Time', 'Fault Time', 'Total Count',
    'Misfeed Count', 'PPH', 'Availability', 'Throughput',
    'Efficiency', 'OEE'
  ],
  [
    'Serial Number', 'Runtime', 'Downtime', 'Paused Time',
    'Fault Time', 'Misfeed Count', 'PPH', 'Availability',
    'Throughput', 'Efficiency'
  ]);

const operator = dashboard('operator',
  [
    'Operators', 'Assigned', 'Running', 'Paused Operators',
    'Faulted', 'Fault Time', 'Avg Fault Time', 'Idle Operators',
    'Worked Time', 'Avg Worked Time', 'Paused Time', 'Avg Paused Time',
    'Down Time', 'Avg Down Time', 'Idle/Paused Operators', 'Down Operators',
    'Paused Machines', 'Idle/Paused Machines', 'Down Machines', 'Total Count',
    'Projected Count', 'Avg Availability', 'Avg Throughput', 'Avg Efficiency',
    'Avg OEE'
  ],
  [
    'Status', 'Operator Name', 'Current Machine', 'Current Machine Serial',
    'Worked Time', 'Downtime', 'Paused Time', 'Fault Time',
    'Total Count', 'Misfeed Count', 'PPH', 'Availability',
    'Throughput', 'Efficiency', 'OEE'
  ],
  [
    'Operator ID', 'Current Machine Serial', 'Downtime', 'Paused Time',
    'Fault Time', 'Misfeed Count', 'PPH', 'Availability',
    'Throughput', 'Efficiency'
  ]);

module.exports = { machine, operator };
