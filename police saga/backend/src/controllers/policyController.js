const PolicyMapping = require('../models/PolicyMapping');
const mappingService = require('../services/mappingService');
const { withTenant } = require('../utils/tenantFilter');
const { validateScopedDistricts, scopedDistrictQuery, districtErrorMessage } = require('../utils/scopedDistricts');
const { logHistory } = require('../services/historyLogService');

// @desc    Get all policy mappings
// @route   GET /api/policies
// @access  Private (Admin)
exports.getPolicies = async (req, res) => {
    try {
        const policies = await PolicyMapping.find(withTenant(req, scopedDistrictQuery(req))).sort({ category_id: 1 });
        res.status(200).json({ success: true, count: policies.length, data: policies });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
};

// @desc    Get single policy mapping
// @route   GET /api/policies/:id
// @access  Private (Admin)
exports.getPolicy = async (req, res) => {
    try {
        const policy = await PolicyMapping.findOne(withTenant(req, { _id: req.params.id, ...scopedDistrictQuery(req) }));
        if (!policy) {
            return res.status(404).json({ success: false, error: 'Policy not found' });
        }
        res.status(200).json({ success: true, data: policy });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
};

// @desc    Create new policy mapping
// @route   POST /api/policies
// @access  Private (Admin)
exports.createPolicy = async (req, res) => {
    try {
        // Never let the client pick the tenant/id — tenant is always the caller's tenant.
        const { tenant_id, _id, id, ...body } = req.body || {};

        const districtCheck = validateScopedDistricts(req, body.districts);
        if (!districtCheck.ok) {
            return res.status(400).json({ success: false, error: districtErrorMessage(districtCheck) });
        }

        const policy = await PolicyMapping.create({
            ...body,
            tenant_id: req.tenantId,
            districts: districtCheck.districts,
            created_by: req.user?.email || req.user?.id || ''
        });
        // Refresh cache
        await mappingService.forceRefresh();
        logHistory(req, { module: 'policies', action: 'create', recordId: policy._id, recordLabel: policy.category_id, changes: { category_id: policy.category_id, severity_level: policy.severity_level } });
        res.status(201).json({ success: true, data: policy });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(400).json({ success: false, error: 'Category ID already exists' });
        }
        res.status(500).json({ success: false, error: err.message });
    }
};

// @desc    Update policy mapping
// @route   PUT /api/policies/:id
// @access  Private (Admin)
exports.updatePolicy = async (req, res) => {
    try {
        // Strip immutable/tenant fields so an update can never move a policy to another tenant.
        const { tenant_id, _id, id, ...body } = req.body || {};
        const policy = await PolicyMapping.findOneAndUpdate(
            withTenant(req, { _id: req.params.id, ...scopedDistrictQuery(req) }),
            { ...body, updated_by: req.user?.email || req.user?.id || '', updated_at: new Date() },
            { new: true, runValidators: true }
        );
        if (!policy) {
            return res.status(404).json({ success: false, error: 'Policy not found' });
        }
        // Refresh cache
        await mappingService.forceRefresh();
        logHistory(req, { module: 'policies', action: 'update', recordId: policy._id, recordLabel: policy.category_id, changes: body });
        res.status(200).json({ success: true, data: policy });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
};

// @desc    Delete policy mapping
// @route   DELETE /api/policies/:id
// @access  Private (Admin)
exports.deletePolicy = async (req, res) => {
    try {
        const policy = await PolicyMapping.findOneAndDelete(withTenant(req, { _id: req.params.id, ...scopedDistrictQuery(req) }));
        if (!policy) {
            return res.status(404).json({ success: false, error: 'Policy not found' });
        }
        // Refresh cache
        await mappingService.forceRefresh();
        logHistory(req, { module: 'policies', action: 'delete', recordId: policy._id, recordLabel: policy.category_id, changes: { category_id: policy.category_id } });
        res.status(200).json({ success: true, data: {} });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
};
