const queryScopingMiddleware = (req, res, next) => {
  console.log('[queryScopingMiddleware] TenantId:', req.tenantId);
  if (!req.tenantId) {
    console.log('[queryScopingMiddleware] No tenantId, skipping');
    return next();
  }

  const originalFind = require('mongoose').Query.prototype.find;
  const originalFindOne = require('mongoose').Query.prototype.findOne;
  const originalFindOneAndUpdate = require('mongoose').Query.prototype.findOneAndUpdate;
  const originalFindOneAndDelete = require('mongoose').Query.prototype.findOneAndDelete;
  const originalUpdateOne = require('mongoose').Query.prototype.updateOne;
  const originalUpdateMany = require('mongoose').Query.prototype.updateMany;
  const originalDeleteOne = require('mongoose').Query.prototype.deleteOne;
  const originalDeleteMany = require('mongoose').Query.prototype.deleteMany;

  const tenantId = req.tenantId;
  const modelsWithoutTenant = ['Tenant', 'SuperAdmin', 'Counter', 'GrievanceSource'];

  const scopeQuery = (originalMethod) => {
    return function(conditions = {}, ...args) {
      const modelName = this.model.modelName;

      if (!modelsWithoutTenant.includes(modelName) && conditions !== null && typeof conditions === 'object') {
        conditions.tenant_id = tenantId;
      }

      return originalMethod.call(this, conditions, ...args);
    };
  };

  require('mongoose').Query.prototype.find = scopeQuery(originalFind);
  require('mongoose').Query.prototype.findOne = scopeQuery(originalFindOne);
  require('mongoose').Query.prototype.findOneAndUpdate = scopeQuery(originalFindOneAndUpdate);
  require('mongoose').Query.prototype.findOneAndDelete = scopeQuery(originalFindOneAndDelete);
  require('mongoose').Query.prototype.updateOne = scopeQuery(originalUpdateOne);
  require('mongoose').Query.prototype.updateMany = scopeQuery(originalUpdateMany);
  require('mongoose').Query.prototype.deleteOne = scopeQuery(originalDeleteOne);
  require('mongoose').Query.prototype.deleteMany = scopeQuery(originalDeleteMany);

  next();
};

module.exports = queryScopingMiddleware;
