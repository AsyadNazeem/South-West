<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import api from '@/api/axios'
import AppPagination from '@/components/common/AppPagination.vue'
import {
  hasPermission as authorization,
  ensureAuthorization
} from '@/auth/authorization.js'
import { createRequestSequence } from '@/composables/useServerPagination.js'
const paginationRequestSequence = createRequestSequence()

// Base path of the inventory stock pages in your router
const STOCK_BASE = '/admin/inventory/stock'

const stocks = ref([])
const loading = ref(true)
const errorMessage = ref('')
const actionError = ref('')
const forbidden = ref(false)
const deletingId = ref(null)

const search = ref('')
const statusFilter = ref('all')
const levelFilter = ref('all')
const page = ref(1); const pageSize = ref(25); const pagination = ref({ total: 0, totalPages: 1 })

// Keys of the item groups that are open
const expanded = ref(new Set())

const showActions = computed(() =>
    authorization('inventory.update') ||
    authorization('inventory.delete')
)

/*
|--------------------------------------------------------------------------
| Stock helpers
|--------------------------------------------------------------------------
*/

const getAvailableQuantity = (stock) =>
    Number(stock.quantity_on_hand || 0) -
    Number(stock.quantity_reserved || 0)

// 'out' | 'low' | 'ok'
const getStockLevel = (stock) => {
  const available = getAvailableQuantity(stock)
  const reorderLevel = Number(stock.reorder_level || 0)

  if (available <= 0) return 'out'

  if (reorderLevel > 0 && available <= reorderLevel) return 'low'

  return 'ok'
}

const getStockStatusClass = (stock) => {
  const level = getStockLevel(stock)

  if (level === 'out') return 'out-of-stock'
  if (level === 'low') return 'low-stock'

  return 'in-stock'
}

const formatQuantity = (quantity) => {
  const value = Number(quantity || 0)

  return Number.isInteger(value) ? value.toString() : value.toFixed(3)
}

/*
|--------------------------------------------------------------------------
| Filtering and grouping
|--------------------------------------------------------------------------
*/

const filteredStocks = computed(() => stocks.value)

// One group per item, with its stock records and totals
const groupedStocks = computed(() => {
  const map = new Map()

  for (const stock of filteredStocks.value) {
    const itemId = stock.item_id ?? stock.item?.id ?? null
    const key = itemId ?? `unknown-${stock.id}`

    if (!map.has(key)) {
      map.set(key, { key, itemId, item: stock.item || null, rows: [] })
    }

    map.get(key).rows.push(stock)
  }

  return [...map.values()]
      .map((group) => {
        const rows = [...group.rows].sort((a, b) =>
            String(a.variant?.variant_sku || '').localeCompare(
                String(b.variant?.variant_sku || ''),
                undefined,
                { numeric: true }
            ) ||
            String(a.location?.code || '').localeCompare(
                String(b.location?.code || ''),
                undefined,
                { numeric: true }
            )
        )

        return {
          ...group,
          rows,
          onHand: rows.reduce((sum, row) => sum + Number(row.quantity_on_hand || 0), 0),
          reserved: rows.reduce((sum, row) => sum + Number(row.quantity_reserved || 0), 0),
          available: rows.reduce((sum, row) => sum + getAvailableQuantity(row), 0),
          lowCount: rows.filter(row => getStockLevel(row) === 'low').length,
          outCount: rows.filter(row => getStockLevel(row) === 'out').length
        }
      })

})

/*
|--------------------------------------------------------------------------
| Open / close groups
|--------------------------------------------------------------------------
*/

const isExpanded = (group) => expanded.value.has(group.key)

const toggleGroup = (group) => {
  const next = new Set(expanded.value)

  if (next.has(group.key)) {
    next.delete(group.key)
  } else {
    next.add(group.key)
  }

  expanded.value = next
}

const allExpanded = computed(() =>
    groupedStocks.value.length > 0 &&
    groupedStocks.value.every(group => expanded.value.has(group.key))
)

const toggleAll = () => {
  expanded.value = allExpanded.value
      ? new Set()
      : new Set(groupedStocks.value.map(group => group.key))
}

watch([search, statusFilter, levelFilter], () => {
  page.value = 1
  loadStocks()
})

/*
|--------------------------------------------------------------------------
| Load and delete
|--------------------------------------------------------------------------
*/

const loadStocks = async () => {
  const requestId = paginationRequestSequence.begin()
  try {
    loading.value = true
    errorMessage.value = ''
    actionError.value = ''

const response = await api.get('/inventory-stock', { params: {
      groupBy: 'product',
      status: statusFilter.value === 'all' ? undefined : statusFilter.value,
      page: page.value, pageSize: pageSize.value, search: search.value.trim() || undefined, level: levelFilter.value === 'all' ? undefined : levelFilter.value } })
  if (!paginationRequestSequence.isCurrent(requestId)) return

    stocks.value = response.data.data || []
    pagination.value = response.data.pagination || { total: groupedStocks.value.length, totalPages: 1 }

    expanded.value = new Set()
  } catch (error) {
    if (!paginationRequestSequence.isCurrent(requestId)) return
    console.error('Failed to load inventory stock:', error)

    const status = error.response?.status

    errorMessage.value =
        error.response?.data?.message ||
        (status === 404
            ? 'Inventory stock endpoint not found (404). Check that the backend mounts /api/inventory-stock.'
            : 'Failed to load inventory stock.')
  } finally {
    if (!paginationRequestSequence.isCurrent(requestId)) return
    loading.value = false
  }
}
const changePage = async (value) => { page.value = value; await loadStocks() }
const changePageSize = async (value) => { pageSize.value = value; page.value = 1; await loadStocks() }

const deleteStock = async (stock) => {
  if (
      !confirm(
          `Are you sure you want to delete the stock record for "${stock.item?.item_name || 'this item'}"` +
          `${stock.variant?.variant_sku ? ` (${stock.variant.variant_sku})` : ''}` +
          ` at "${stock.location?.name || 'this location'}"?`
      )
  ) {
    return
  }

  try {
    deletingId.value = stock.id
    actionError.value = ''

    await api.delete(`/inventory-stock/${stock.id}`)

    await loadStocks()
  } catch (error) {
    console.error('Failed to delete inventory stock:', error)

    actionError.value =
        error.response?.data?.message ||
        'Failed to delete inventory stock.'
  } finally {
    deletingId.value = null
  }
}

onMounted(async () => {
  // Wait for the user's permissions before checking them
  try {
    await ensureAuthorization()
  } catch (error) {
    console.error('Failed to load authorization:', error)
  }

  if (!authorization('inventory.view')) {
    forbidden.value = true
    loading.value = false
    errorMessage.value =
        'You do not have permission to view inventory stock.'
    return
  }

  loadStocks()
})
</script>

<template>
  <div class="page-container">

    <!-- Header -->
    <div class="page-header">

      <div>
        <h1>Inventory Stock</h1>

        <p>
          View and manage stock quantities across inventory locations, grouped by item.
        </p>
      </div>

      <router-link
          v-if="authorization('inventory.create')"
          :to="`${STOCK_BASE}/create`"
          class="primary-button"
      >
        + Add Stock
      </router-link>

    </div>


    <!-- Error -->
    <div
        v-if="errorMessage"
        class="error-state"
        role="alert"
    >
      <span>{{ errorMessage }}</span>

      <button
          v-if="!forbidden"
          type="button"
          class="action-button"
          @click="loadStocks"
      >
        Try Again
      </button>
    </div>

    <div
        v-if="actionError"
        class="error-state"
        role="alert"
    >
      <span>{{ actionError }}</span>

      <button
          type="button"
          class="action-button"
          @click="actionError = ''"
      >
        Dismiss
      </button>
    </div>


    <template v-if="!forbidden">

      <!-- Filters -->
      <div class="filter-card">

        <div class="search-box">

          <input
              v-model="search"
              type="search"
              placeholder="Search item, variant or location..."
              aria-label="Search stock"
          />

        </div>


        <select v-model="statusFilter" aria-label="Filter by status">

          <option value="all">
            All Status
          </option>

          <option value="active">
            Active
          </option>

          <option value="inactive">
            Inactive
          </option>

        </select>


        <select v-model="levelFilter" aria-label="Filter by stock level">

          <option value="all">
            All Stock Levels
          </option>

          <option value="low">
            Low Stock
          </option>

          <option value="out">
            Out of Stock
          </option>

        </select>


        <button
            type="button"
            class="action-button refresh"
            :disabled="loading || !groupedStocks.length"
            @click="toggleAll"
        >
          {{ allExpanded ? 'Collapse All' : 'Expand All' }}
        </button>


        <button
            type="button"
            class="action-button refresh"
            :disabled="loading"
            @click="loadStocks"
        >
          Refresh
        </button>

      </div>


      <p
          v-if="!loading && groupedStocks.length"
          class="results-summary"
      >
        {{ groupedStocks.length }} item(s) · {{ filteredStocks.length }} stock record(s)
      </p>


      <!-- Loading -->
      <div
          v-if="loading"
          class="table-card"
          aria-busy="true"
      >
        <div class="empty-state">
          <span class="spinner" aria-hidden="true"></span>
          Loading inventory stock...
        </div>
      </div>


      <!-- Empty -->
      <div
          v-else-if="!groupedStocks.length"
          class="table-card"
      >
        <div class="empty-state">
          No inventory stock found.
        </div>
      </div>



      <!-- Items with their stock records -->
      <div v-else class="table-card stock-table-card">
        <div class="table-wrapper stock-table-wrapper">
          <table class="stock-table">
            <thead>
              <tr>
                <th class="col-toggle">#</th>
                <th>Variant</th>
                <th>Location</th>
                <th>On Hand</th>
                <th>Reserved</th>
                <th>Available</th>
                <th>Reorder Level</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>

            <tbody>
              <template
                v-for="(group, groupIndex) in groupedStocks"
                :key="group.key"
              >
                <tr
                  class="item-group-row"
                  @click="toggleGroup(group)"
                >
                  <td class="col-toggle">
                    <button
                  type="button"
                  class="expand-button"
                  :class="{ open: isExpanded(group) }"
                  :aria-expanded="isExpanded(group)"
                  :aria-label="isExpanded(group) ? 'Collapse stock' : 'Expand stock'"
                  @click.stop="toggleGroup(group)"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M6 3.5l4.5 4.5L6 12.5" />
                  </svg>
                </button>
                    <span class="group-number">
                      {{ (page - 1) * pageSize + groupIndex + 1 }}
                    </span>
                  </td>

                  <td colspan="3">
                    <div class="stock-group-details">
                      <strong>
                        {{ group.item?.item_name || 'Unknown Item' }}
                      </strong>
                      <span class="count-pill">
                        {{ group.item?.item_code || '-' }}
                      </span>
                    </div>
                  </td>

                  <td colspan="4">
                    <div class="group-summary">

              <span class="count-pill">
                <em>Records</em>
                {{ group.rows.length }}
              </span>

              <span class="count-pill">
                <em>On hand</em>
                {{ formatQuantity(group.onHand) }}
              </span>

              <span class="count-pill">
                <em>Available</em>
                {{ formatQuantity(group.available) }}
              </span>

              <span
                  v-if="group.lowCount"
                  class="count-pill low-stock"
              >
                {{ group.lowCount }} low
              </span>

              <span
                  v-if="group.outCount"
                  class="count-pill out-of-stock"
              >
                {{ group.outCount }} out
              </span>

            </div>
                  </td>

                  <td>
                    <div
                v-if="group.itemId"
                class="action-buttons" @click.stop
            >

              <router-link
                  v-if="authorization('inventory.create')"
                  :to="{ path: `${STOCK_BASE}/create`, query: { item_id: group.itemId } }"
                  class="action-button"
              >
                Add Stock
              </router-link>

              <router-link
                  v-if="authorization('inventory.update')"
                  :to="`${STOCK_BASE}/edit-item/${group.itemId}`"
                  class="action-button edit"
              >
                Bulk Edit
              </router-link>

            </div>
                  </td>
                </tr>

                <tr
                  v-for="(stock, stockIndex) in group.rows"
                  :key="stock.id"
                  v-show="isExpanded(group)"
                  class="group-variant-row"
                  :class="{ 'row-inactive': !stock.is_active }"
              >

                <td class="col-toggle">
                  {{ (page - 1) * pageSize + groupIndex + 1 }}.{{ stockIndex + 1 }}
                </td>

                <!-- Variant -->
                <td data-label="Variant">

                  <div class="cell-info">

                    <strong>
                      {{ stock.variant?.variant_sku || 'No variant' }}
                    </strong>

                    <small v-if="stock.variant?.variant_name">
                      {{ stock.variant.variant_name }}
                    </small>

                  </div>

                </td>


                <!-- Location -->
                <td data-label="Location">

                  <div class="cell-info">

                    <strong>
                      {{ stock.location?.code || '-' }}
                    </strong>

                    <small>
                      {{ stock.location?.name || 'Unknown Location' }}
                    </small>

                  </div>

                </td>


                <td data-label="On Hand">

                  <strong>
                    {{ formatQuantity(stock.quantity_on_hand) }}
                  </strong>

                </td>


                <td data-label="Reserved">
                  {{ formatQuantity(stock.quantity_reserved) }}
                </td>


                <td data-label="Available">

                  <span
                      class="quantity-badge"
                      :class="getStockStatusClass(stock)"
                  >
                    {{ formatQuantity(getAvailableQuantity(stock)) }}
                  </span>

                </td>


                <td data-label="Reorder Level">
                  {{ formatQuantity(stock.reorder_level) }}
                </td>


                <td data-label="Status">

                  <span
                      class="status-badge"
                      :class="stock.is_active ? 'active' : 'inactive'"
                  >
                    {{ stock.is_active ? 'Active' : 'Inactive' }}
                  </span>

                </td>


                <td
                    data-label="Actions"
                >

                  <div class="action-buttons">

                    <router-link
                        v-if="authorization('inventory.update')"
                        :to="`${STOCK_BASE}/edit/${stock.id}`"
                        class="action-button edit"
                    >
                      Edit
                    </router-link>


                    <button
                        v-if="authorization('inventory.delete')"
                        type="button"
                        class="action-button delete"
                        :disabled="deletingId === stock.id"
                        @click="deleteStock(stock)"
                    >
                      {{ deletingId === stock.id ? 'Deleting...' : 'Delete' }}
                    </button>

                  </div>

                </td>

              </tr>

              </template>
            </tbody>
          </table>
        </div>
      </div>

      <AppPagination
        page-size-label="Products per page"
        item-label="products"
        :page="page"
        :page-size="pageSize"
        :total="pagination.total"
        :total-pages="pagination.totalPages"
        :loading="loading"
        @update:page="changePage"
        @update:page-size="changePageSize"
      />

    </template>

  </div>
</template>

<style scoped>

.page-container {
  width: 100%;
  font-family: var(--font-family);
}

/* =========================
   Page Header
   ========================= */

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-2xl);
}

.page-header h1 {
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.page-header p {
  margin-top: 5px;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

/* =========================
   Buttons
   ========================= */

.primary-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px var(--spacing-lg);
  border-radius: var(--radius-lg);
  background: var(--color-primary);
  color: var(--color-text-light);
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  white-space: nowrap;
  transition: background var(--transition-fast);
}

.primary-button:hover {
  background: var(--color-primary-hover);
}

.action-buttons {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}

.action-button {
  display: inline-flex;
  align-items: center;
  padding: 6px var(--spacing-md);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast),
  color var(--transition-fast),
  border-color var(--transition-fast);
}

.action-button:hover:not(:disabled) {
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
}

.action-button.edit:hover:not(:disabled) {
  background: var(--color-primary-light);
  border-color: var(--color-primary-light);
  color: var(--color-primary);
}

.action-button.delete:hover:not(:disabled) {
  background: var(--color-danger-bg);
  border-color: var(--color-danger-light);
  color: var(--color-danger);
}

.action-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.action-button.refresh {
  height: 40px;
  padding: 0 var(--spacing-lg);
  border-radius: var(--radius-lg);
  font-size: var(--font-size-md);
}

.action-button:focus-visible,
.primary-button:focus-visible,
.group-toggle:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

/* =========================
   Filters
   ========================= */

.filter-card {
  display: flex;
  align-items: center;
  gap: var(--spacing-md);
  margin-bottom: var(--spacing-lg);
  padding: var(--spacing-xl);
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.search-box {
  flex: 1;
  min-width: 0;
  max-width: 420px;
}

.search-box input,
.filter-card select {
  height: 40px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-md);
  outline: none;
  transition: border-color var(--transition-fast),
  box-shadow var(--transition-fast);
}

.search-box input {
  width: 100%;
  box-sizing: border-box;
  padding: 0 var(--spacing-lg);
}

.search-box input::placeholder {
  color: var(--color-text-muted);
}

.filter-card select {
  min-width: 150px;
  padding: 0 var(--spacing-md);
  color: var(--color-text-secondary);
  cursor: pointer;
}

.search-box input:focus,
.filter-card select:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-light);
}

.results-summary {
  margin: 0 0 var(--spacing-md);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

/* =========================
   Item groups
   ========================= */

.group-list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
}

.item-group {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.group-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--spacing-md) var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg);
  background: var(--color-hover-bg);
}

.group-toggle {
  display: flex;
  align-items: center;
  flex: 1 1 260px;
  gap: var(--spacing-md);
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.chevron {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  color: var(--color-text-secondary);
  transition: transform var(--transition-fast);
}

.chevron.open {
  transform: rotate(90deg);
}

.group-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.group-title strong {
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.group-title small {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.group-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--spacing-sm);
}

.summary-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}

.summary-pill em {
  color: var(--color-text-secondary);
  font-style: normal;
  font-weight: var(--font-weight-regular, 400);
}

.summary-pill.low-stock {
  border-color: transparent;
  background: var(--color-warning-bg, #fef3c7);
  color: var(--color-warning, #92400e);
}

.summary-pill.out-of-stock {
  border-color: transparent;
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

.group-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}

/* =========================
   Table
   ========================= */

.table-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.table-container {
  overflow-x: auto;
  border-top: 1px solid var(--color-border-light);
}

table {
  width: 100%;
  border-collapse: collapse;
}

th {
  padding: var(--spacing-md) var(--spacing-lg);
  text-align: left;
  white-space: nowrap;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-secondary);
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border-light);
}

td {
  padding: 14px var(--spacing-lg);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border-light);
  vertical-align: middle;
}

td strong {
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

tbody tr {
  transition: background var(--transition-fast);
}

tbody tr:hover {
  background: var(--color-surface-hover);
}

tbody tr:last-child td {
  border-bottom: none;
}

.cell-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cell-info small {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

/* =========================
   Badges
   ========================= */

.quantity-badge,
.status-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}

.quantity-badge.in-stock,
.status-badge.active {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.quantity-badge.low-stock {
  background: var(--color-warning-bg, #fef3c7);
  color: var(--color-warning, #92400e);
}

.quantity-badge.out-of-stock {
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

.status-badge.inactive {
  background: var(--color-hover-bg);
  color: var(--color-text-secondary);
}

/* =========================
   States
   ========================= */

.empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-md);
  padding: 50px var(--spacing-xl);
  text-align: center;
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}

.spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-primary);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.error-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg);
  border-radius: var(--radius-lg);
  background: var(--color-danger-bg);
  color: var(--color-danger);
  font-size: var(--font-size-sm);
}

/* =========================
   Touch devices
   ========================= */

@media (pointer: coarse) {
  .action-button {
    min-height: 40px;
  }

  .search-box input,
  .filter-card select {
    height: 44px;
    font-size: 16px; /* stops iOS zooming into the field */
  }

  .group-toggle {
    min-height: 44px;
  }
}

/* =========================
   Responsive
   ========================= */

@media (max-width: 900px) {
  .filter-card {
    flex-wrap: wrap;
  }

  .search-box {
    flex-basis: 100%;
    max-width: none;
  }
}

@media (max-width: 700px) {
  .page-header,
  .filter-card {
    flex-direction: column;
    align-items: stretch;
  }

  .page-header {
    align-items: flex-start;
  }

  .filter-card select {
    width: 100%;
  }

  .error-state {
    flex-direction: column;
    align-items: flex-start;
  }

  .group-header {
    padding: var(--spacing-md);
  }

  .group-actions {
    width: 100%;
  }

  .group-actions .action-button {
    flex: 1;
    justify-content: center;
  }


}

@media (prefers-reduced-motion: reduce) {
  .chevron,
  tbody tr {
    transition: none;
  }

  .spinner {
    animation-duration: 1.6s;
  }
}


.group-number {
  display: inline-block;
  margin-left: 6px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.item-group-row .col-toggle,
.group-variant-row .col-toggle {
  min-width: 76px;
  white-space: nowrap;
}

.page-container {
  width: 100%;
  font-family: var(--font-family);
}

/* =========================
   Page Header
   ========================= */

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-2xl);
}

.page-header h1 {
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.page-header p {
  margin-top: 5px;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

/* =========================
   Buttons
   ========================= */

.primary-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px var(--spacing-lg);
  border: none;
  border-radius: var(--radius-lg);
  background: var(--color-primary);
  color: var(--color-text-light);
  font-family: inherit;
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast);
}

.primary-button:hover {
  background: var(--color-primary-hover);
}

.action-buttons {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  white-space: nowrap;
}

.action-button {
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast),
  color var(--transition-fast),
  border-color var(--transition-fast);
}

.action-button:hover:not(:disabled) {
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
}

.action-button.edit:hover:not(:disabled) {
  background: var(--color-primary-light);
  border-color: var(--color-primary-light);
  color: var(--color-primary);
}

.action-button.delete:hover:not(:disabled) {
  background: var(--color-danger-bg);
  border-color: var(--color-danger-light);
  color: var(--color-danger);
}

.action-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.action-button.refresh {
  height: 40px;
  padding: 0 var(--spacing-lg);
  border-radius: var(--radius-lg);
  font-size: var(--font-size-md);
}

/* =========================
   Filters
   ========================= */

.filter-card {
  display: flex;
  align-items: center;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-lg);
  padding: var(--spacing-xl);
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.search-box {
  flex: 1;
  max-width: 420px;
}

.search-box input,
.filter-card select {
  box-sizing: border-box;
  height: 40px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-md);
  outline: none;
  transition: border-color var(--transition-fast),
  box-shadow var(--transition-fast);
}

.search-box input {
  width: 100%;
  padding: 0 var(--spacing-lg);
}

.search-box input::placeholder {
  color: var(--color-text-muted);
}

.filter-card select {
  min-width: 160px;
  padding: 0 var(--spacing-md);
  color: var(--color-text-secondary);
  cursor: pointer;
}

.search-box input:focus,
.filter-card select:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-light);
}

/* =========================
   Table
   ========================= */

.table-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.table-container {
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
}

th {
  padding: var(--spacing-md) var(--spacing-lg);
  text-align: left;
  white-space: nowrap;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-secondary);
  background: var(--color-hover-bg);
  border-bottom: 1px solid var(--color-border-light);
}

td {
  padding: 7px var(--spacing-lg);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border-light);
  vertical-align: middle;
}

td strong {
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

tbody tr:last-child td {
  border-bottom: none;
}

.col-toggle {
  width: 56px;
}

/* ---- Item group rows ---- */

.item-group-row {
  background: var(--color-hover-bg);
  cursor: pointer;
  transition: background var(--transition-fast);
}

.item-group-row:hover {
  background: var(--color-primary-light);
}

.item-group-row td {
  padding-top: 8px;
  padding-bottom: 8px;
}

/* Accent bar on the left of an expanded group */
.item-group-row.expanded > td:first-child {
  box-shadow: inset 3px 0 0 var(--color-primary);
}

.group-name {
  font-size: var(--font-size-md);
}

.group-code {
  display: inline-block;
  margin-left: var(--spacing-md);
  padding: 2px 10px;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  letter-spacing: 0.02em;
  vertical-align: middle;
}

.expand-button {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background var(--transition-fast),
  color var(--transition-fast),
  border-color var(--transition-fast);
}

.expand-button:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.expand-button svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform var(--transition-fast);
}

.expand-button.open svg {
  transform: rotate(90deg);
}

.expand-button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

/* ---- Variant rows ---- */

.group-variant-row {
  background: var(--color-surface);
  transition: background var(--transition-fast);
}

.group-variant-row:hover {
  background: var(--color-surface-hover);
}

.group-variant-row > td:first-child {
  padding-left: var(--spacing-2xl);
  box-shadow: inset 3px 0 0 var(--color-primary-light);
  color: var(--color-text-muted);
}

.group-variant-row.row-inactive td:not(:last-child) {
  opacity: 0.6;
}

/* =========================
   Badges
   ========================= */

.status-badge,
.count-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: var(--radius-full);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}

.status-badge.default,
.count-pill.primary {
  background: var(--color-primary-light);
  color: var(--color-primary);
}

.status-badge.neutral,
.count-pill {
  background: var(--color-surface);
  color: var(--color-text-secondary);
  border: 1px solid var(--color-border-light);
}

.status-badge.neutral {
  background: var(--color-hover-bg);
  border-color: transparent;
}

.status-badge.active,
.count-pill.success {
  background: var(--color-success-bg);
  color: var(--color-success);
  border-color: transparent;
}

.status-badge.inactive,
.count-pill.danger {
  background: var(--color-danger-bg);
  color: var(--color-danger);
  border-color: transparent;
}

.count-pill.primary {
  border-color: transparent;
}

/* =========================
   States
   ========================= */

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing-sm);
  padding: 50px var(--spacing-xl);
  text-align: center;
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}

.empty-state strong {
  font-size: var(--font-size-md);
  color: var(--color-text-primary);
}

.empty-state .primary-button {
  margin-top: var(--spacing-md);
}

.error-state,
.success-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-lg);
  margin-bottom: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg);
  border-radius: var(--radius-lg);
  font-size: var(--font-size-sm);
}

.error-state {
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

.success-state {
  background: var(--color-success-bg);
  color: var(--color-success);
}

/* =========================
   Responsive
   ========================= */

@media (max-width: 900px) {
  .filter-card {
    flex-wrap: wrap;
  }

  .search-box {
    flex-basis: 100%;
    max-width: none;
  }
}

@media (max-width: 700px) {
  .page-header,
  .filter-card {
    flex-direction: column;
    align-items: stretch;
  }

  .page-header {
    align-items: flex-start;
  }

  .filter-card select {
    width: 100%;
  }

  .error-state {
    flex-direction: column;
    align-items: flex-start;
  }
}

.cell-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cell-info small {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}


.quantity-badge,
.status-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}

.quantity-badge.in-stock,
.status-badge.active {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.quantity-badge.low-stock {
  background: var(--color-warning-bg, #fef3c7);
  color: var(--color-warning, #92400e);
}

.quantity-badge.out-of-stock {
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

.status-badge.inactive {
  background: var(--color-hover-bg);
  color: var(--color-text-secondary);
}



/* Inventory Stock specific layout */

.stock-table-wrapper {
  overflow-x: auto;
}

.stock-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 1100px;
}

.stock-group-details {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.stock-group-details strong {
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.stock-table .item-group-row > td {
  padding-top: 8px;
  padding-bottom: 8px;
  vertical-align: middle;
}

.stock-table .group-variant-row > td {
  padding-top: 7px;
  padding-bottom: 7px;
  vertical-align: middle;
}

.stock-table .col-toggle {
  min-width: 76px;
  white-space: nowrap;
}

.stock-table .expand-button {
  width: 28px;
  height: 28px;
}

.stock-table .expand-button svg {
  width: 14px;
  height: 14px;
}

.group-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.group-summary em {
  font-style: normal;
}

.count-pill.low-stock {
  background: var(--color-warning-bg, #fef3c7);
  color: var(--color-warning, #92400e);
}

.count-pill.out-of-stock {
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

.stock-table .action-buttons {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}

.stock-table .action-button {
  padding: 4px 9px;
}

.stock-table .action-button.delete:hover:not(:disabled) {
  background: var(--color-danger-bg);
  color: var(--color-danger);
}

/* Preserve the grouped table on smaller screens. */
@media (max-width: 900px) {
  .stock-table-wrapper {
    overflow-x: auto;
  }
}

</style>
