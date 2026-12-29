let editingProjectId = null;
let currentProjects = [];

async function loadProjects() {
    try {
        const response = await apiRequest('/projects');
        if (response.ok) {
            currentProjects = await response.json();
            displayProjects(currentProjects);
        } else {
            showMessage(t('projects.error_load'));
        }
    } catch (error) {
        showMessage(t('common.error_connection'));
    }
}

function displayProjects(projects) {
    const container = document.getElementById('projectsList');

    if (projects.length === 0) {
        container.innerHTML = `<p style="grid-column: 1/-1; text-align: center; color: #666;">${escapeHtml(t('projects.empty'))}</p>`;
        return;
    }

    container.innerHTML = projects.map(project => `
        <div class="project-card" onclick="openProject(${project.id})">
            <div class="project-card-header">
                <div class="project-title">${escapeHtml(project.title)}</div>
                <div class="card-actions">
                    ${descriptionButton(project.description, `showProjectDescription(${project.id}, this)`)}
                    ${project.owner ? `<button type="button" class="menu-trigger-btn"
                        onclick="event.stopPropagation(); toggleProjectMenu(${project.id}, this)">⋮</button>` : ''}
                </div>
            </div>
        </div>
    `).join('');
}

function findProject(projectId) {
    return currentProjects.find(p => p.id === projectId) || null;
}

function showProjectDescription(projectId, button) {
    const project = findProject(projectId);
    if (project) togglePopup(button, escapeHtml(project.description), 'description');
}

function toggleProjectMenu(projectId, button) {
    togglePopup(button, `
        <div class="menu-item" onclick="editProjectFromCard(${projectId})">
            ${icon('menu_edit')}${escapeHtml(t('common.edit'))}
        </div>
        <div class="menu-item" onclick="shareProject(${projectId})">
            ${icon('menu_share')}${escapeHtml(t('common.share'))}
        </div>
        <div class="menu-item menu-item-danger" onclick="deleteProject(${projectId})">
            ${icon('menu_delete')}${escapeHtml(t('common.delete'))}
        </div>`, 'menu');
}

function editProjectFromCard(projectId) {
    const project = findProject(projectId);
    if (project) editProject(projectId, project.title, project.description || '');
}

function openProject(projectId) {
    window.location.href = `./project.html?id=${projectId}`;
}

function shareProject(projectId) {
    window.location.href = `./share.html?id=${projectId}`;
}

async function createProject(title, description) {
    try {
        const response = await apiRequest('/projects', {
            method: 'POST',
            body: JSON.stringify({ title, description })
        });

        if (response.ok) {
            closeProjectModal();
            const project = await response.json();
            currentProjects.push(project);
            displayProjects(currentProjects);
            showMessage(t('projects.created'), 'success');
        } else {
            showMessage(t('projects.error_create'));
        }
    } catch (error) {
        showMessage(t('projects.error_create'));
    }
}

async function updateProject(id, title, description) {
    try {
        const response = await apiRequest(`/projects/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ title, description })
        });

        if (response.ok) {
            closeProjectModal();
            loadProjects();
            showMessage(t('projects.updated'), 'success');
        } else {
            showMessage(t('projects.error_update'));
        }
    } catch (error) {
        showMessage(t('projects.error_update'));
    }
}

async function deleteProject(id) {
    if (confirm(t('common.confirm_delete_project'))) {
        try {
            const response = await apiRequest(`/projects/${id}`, { method: 'DELETE' });

            if (response.ok) {
                loadProjects();
                showMessage(t('projects.deleted'), 'success');
            } else {
                showMessage(t('projects.error_delete'));
            }
        } catch (error) {
            showMessage(t('projects.error_delete'));
        }
    }
}

function showCreateProjectModal() {
    editingProjectId = null;
    document.getElementById('projectModalTitle').textContent = t('projects.create_title');
    document.getElementById('projectTitle').value = '';
    document.getElementById('projectDescription').value = '';
    document.getElementById('projectModal').classList.add('active');
}

function editProject(id, title, description) {
    editingProjectId = id;
    document.getElementById('projectModalTitle').textContent = t('projects.edit_title');
    document.getElementById('projectTitle').value = title;
    document.getElementById('projectDescription').value = description;
    document.getElementById('projectModal').classList.add('active');
}

function closeProjectModal() {
    document.getElementById('projectModal').classList.remove('active');
}

document.getElementById('projectForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('projectTitle').value;
    const description = document.getElementById('projectDescription').value;

    if (editingProjectId) {
        await updateProject(editingProjectId, title, description);
    } else {
        await createProject(title, description);
    }
});

// Инициализация: дождаться i18n, потом загружать данные
(async () => {
    await initI18n();
    loadUserInfo();
    loadProjects();
})();