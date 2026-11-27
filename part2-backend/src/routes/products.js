const express = require('express');
const { validate } = require('../middleware');
const schemas = require('../utils/schemas');

module.exports = function productsRoutes(productService) {
  const r = express.Router();
  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

  r.get('/', validate(schemas.listQuery, 'query'), wrap(async (req, res) => res.json(await productService.list(req.validQuery))));
  r.get('/:id', wrap(async (req, res) => res.json({ data: await productService.get(req.params.id) })));
  r.post('/', validate(schemas.createProduct), wrap(async (req, res) => res.status(201).json({ data: await productService.create(req.body) })));
  r.put('/:id', validate(schemas.updateProduct), wrap(async (req, res) => res.json({ data: await productService.update(req.params.id, req.body) })));
  return r;
};

