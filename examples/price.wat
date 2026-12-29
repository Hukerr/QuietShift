;; v2: each item costs 80 units. The v1 implementation in the host charges 100.
(module
  (func (export "price") (param $count i32) (result i32)
    local.get $count
    i32.const 80
    i32.mul))
