const idPattern = '^[a-f0-9]{64}$';

module.exports = function layoutLibrarySchema(layoutSchema) {
  return {
    type: 'object', propertyNames: { pattern: idPattern },
    additionalProperties: {
      type: 'object', required: ['id', 'name', 'layout', 'createdAt'], additionalProperties: false,
      properties: {
        id: { type: 'string', pattern: idPattern },
        name: { type: 'string', minLength: 1, maxLength: 80 },
        layout: layoutSchema,
        createdAt: { type: 'string', format: 'date-time' }
      }
    }
  };
};
